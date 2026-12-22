/**
 * Tier List Maker.
 *
 * Rank the archetypes of a format, the distinct arts of one card, or the formats
 * themselves, and export the result as a JPG. The card-art tab is the reason
 * the art-grouping pipeline exists: Rare Candy has twenty-two printings but
 * fourteen distinct illustrations, and ranking the same picture six times is
 * not a tier list.
 *
 * The structural rule the whole page follows: **the board is the document.**
 * The exported image and the on-screen board are the same node, so every
 * control lives outside it or sits inside it at opacity 0. Export is one call
 * on that node with nothing to strip first.
 * @module pages/TierListPage
 */

import {
  type Accessor,
  batch,
  createEffect,
  createMemo,
  createResource,
  createSignal,
  For,
  onCleanup,
  onMount,
  Show,
  type Signal
} from 'solid-js';
import { useSearchParams } from '@solidjs/router';
import { parseCardUid } from '../../shared/data/cardIdentity';
import { EmptyState } from '../components/EmptyState';
import { Skeleton } from '@ciphermaniac/design/components/Skeleton';
import { CardImage } from '../components/CardImage';
import SPRITE_SLUGS from '../../shared/pokemon/sprites.json';
import { getArchetypeIconMap, resolveArchetypeIcons } from '../lib/data';
// Not from lib/data, which every page loads: its frozen formats are for this page alone.
import { fetchFormatArchetypes, loadTierFormats, type TierFormat, tierFormat, tierFormats } from '../lib/data/formats';
import { type ArtCard, browsableArtCards, fetchArtCards, findArtCard } from '../lib/data/artGroups';
import { downloadBlob, isTouchDevice } from '../lib/download';
import { latestValue } from '../lib/resource';
import { fitBoardForExport } from '../lib/tierList/exportFit';
import { shrinkCardArt } from '../lib/tierList/exportImages';
import { installItemSortable, type ItemDrop } from '../lib/tierList/itemSortable';
import { installRowSortable } from '../lib/tierList/rowSortable';
import { getSynonymDatabase } from '../utils/cardSynonyms';
import { loadExporter } from '../utils/fontEmbed';
import { Actions, DockStrip } from './tierList/Actions';
import { Combo, splitMatch } from '@ciphermaniac/design/components/Combo';
import { type CanonicalOption, Editor, type EditorTarget, type SpriteOption } from './tierList/Editor';
import { useCustomFormats } from './tierList/customFormats';
import { customFormatItem, FORMAT_ITEMS, FORMAT_LABELS } from './tierList/formats';
import { QuickRank } from './tierList/QuickRank';
import { animateRows, collapseRow } from './tierList/rowMotion';
import { Shot } from './tierList/Shot';
import { TierBoard } from './tierList/TierBoard';
import {
  type CustomArchetype,
  type CustomFormat,
  decodeShare,
  defaultTiers,
  distribute,
  encodeShare,
  isTierMode,
  type Placement,
  type Tier,
  type TierItem,
  type TierMode,
  TRAY,
  withAddedTier,
  withDeletedTier,
  withDroppedItem,
  withEditedTier,
  withMovedTier,
  withRenamedPlacement,
  withTierOrder
} from './tierList/model';
import '../styles/pages/tier-list.css';

/**
 * Labels default per view because the views need different things: a bare
 * sprite is not identifiable, while a wall of card art reads fine without a
 * caption under every tile. Once the user chooses, their choice wins in every
 * view — an explicit decision outranks our guess everywhere, not only where it
 * was made.
 */
const LABEL_DEFAULT: Record<TierMode, boolean> = { icons: true, previews: false, arts: false, formats: false };

/**
 * Tile height per view, for before there is a tile to measure.
 *
 * The board draws its empty rows from `--tl-item-h`, and nothing can set that
 * until the archetype index lands — so without a seed the rows came up against
 * the stylesheet's fallback and snapped to their real height a second later.
 *
 * These are the settled values `measureTile` produces in each view, read off
 * the running page rather than computed: the icon chip in particular does not
 * come out where its CSS box suggests. They stay a seed, not an authority —
 * `measureTile` overwrites each one as soon as a real tile exists, which is
 * what keeps them honest if a tile's styling changes.
 */
const NOMINAL_ITEM_H: Record<TierMode, { bare: number; labelled: number }> = {
  icons: { bare: 44, labelled: 40 },
  previews: { bare: 72, labelled: 90 },
  arts: { bare: 70, labelled: 87 },
  // A format's name sits on its art, so the label toggle does not change it.
  formats: { bare: 69, labelled: 69 }
};

/**
 * What the editor popover is open on, by id.
 *
 * Ids, not objects: editing a tier replaces its object, and a popover holding
 * the old one goes stale — so the target it renders from is derived fresh from
 * `tiers()` and `custom()` instead. A null archetype id is a new one.
 */
type EditSubject = { kind: 'tier'; id: string } | { kind: 'archetype' | 'format'; id: number | null };

/**
 * Below this the page is a different tool.
 *
 * A 124px plate and a tray that starts 500px under the board are a desktop
 * arrangement: on a phone the only interaction the page has — moving a tile
 * into a tier — became a drag across most of a 2,200px document. Under this
 * width the tray docks to the bottom edge, the actions ride the dock, and a tap
 * on a tile followed by a tap on a tier does what the drag did. Matches the
 * phone block in tier-list.css; the two have to agree.
 */
const PHONE_QUERY = '(max-width: 720px)';
const EXPORT_SCALE = 2;

const MODE_LABELS: { value: TierMode; label: string }[] = [
  { value: 'icons', label: 'Archetypes' },
  { value: 'arts', label: 'Card arts' },
  { value: 'formats', label: 'Formats' }
];

/** What the board is about, for share links and export filenames. */
function subjectOf(mode: TierMode, format: TierFormat, card: ArtCard | undefined): { id: string; name: string } {
  if (mode === 'arts') {
    return { id: card?.key ?? '', name: card?.name ?? 'cards' };
  }
  return mode === 'formats' ? { id: '', name: 'formats' } : { id: format.id, name: format.label };
}

/**
 * The picker's two halves. Formats still being played move; the ones below the
 * divide are settled, so a list made from one stays true indefinitely.
 */
const FORMAT_GROUPS: { group: TierFormat['group']; label: string }[] = [
  { group: 'current', label: 'Current formats' },
  { group: 'past', label: 'Past formats' }
];

/** Title-case a sprite slug: `arcanine-hisui` → `Arcanine (Hisui)`. */
function spriteLabel(slug: string): string {
  const [head, ...form] = slug.split('-');
  const cap = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1);
  return cap(head ?? slug) + (form.length ? ` (${form.map(cap).join(' ')})` : '');
}

/**
 * Every Pokémon sprite our source provides. This is deliberately separate
 * from the format/archetype icon sources: custom archetypes should not be
 * limited to Pokémon that happen to have appeared in a report.
 */
const SPRITES: SpriteOption[] = [...new Set(SPRITE_SLUGS)].sort().map(slug => ({ slug, label: spriteLabel(slug) }));

/** The view rides in the URL, so a link can open straight onto Formats. */
function useViewParam(): Signal<TierMode> {
  const [searchParams, setSearchParams] = useSearchParams();
  const [mode, setMode] = createSignal<TierMode>(isTierMode(searchParams.view) ? searchParams.view : 'icons');
  createEffect(() => {
    setSearchParams({ view: mode() === 'icons' ? undefined : mode() }, { replace: true });
  });
  return [mode, setMode];
}

function useTierListPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [artCards] = createResource(fetchArtCards);
  const [synonyms] = createResource(getSynonymDatabase);

  const [mode, setMode] = useViewParam();
  const [labelChoice, setLabelChoice] = createSignal<boolean | null>(null);
  const [tiers, setTiers] = createSignal<Tier[]>(defaultTiers());
  const [placement, setPlacement] = createSignal<Placement>(new Map());
  const [custom, setCustom] = createSignal<CustomArchetype[]>([]);
  const [cardKey, setCardKey] = createSignal('');
  const [title, setTitle] = createSignal('');
  const [editing, setEditing] = createSignal<EditSubject | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [shot, setShot] = createSignal<File | null>(null);
  // Tap-to-place: the tile a tap picked up, waiting for a tier to land in.
  const [held, setHeld] = createSignal<string | null>(null);
  const [ranking, setRanking] = createSignal(false);

  const phoneQuery = typeof window === 'undefined' ? null : window.matchMedia(PHONE_QUERY);
  const [phone, setPhone] = createSignal(phoneQuery?.matches ?? false);

  let board: HTMLDivElement | undefined;
  let nextCustomId = 1;
  const formats = useCustomFormats({ setPlacement, onDone: () => setEditing(null) });
  const { customFormats, setCustomFormats } = formats;

  // Resolved, not raw: an unknown id in the URL falls back to Standard rather
  // than fetching a format that does not exist.
  const format = (): TierFormat =>
    tierFormat(typeof searchParams.format === 'string' ? searchParams.format : undefined);
  const [archetypes] = createResource(() => format().id, fetchFormatArchetypes);

  const labels = (): boolean => labelChoice() ?? LABEL_DEFAULT[mode()];
  const cards = (): ArtCard[] => latestValue(artCards) ?? [];
  const browseCards = createMemo<ArtCard[]>(() => browsableArtCards(cards()));
  // Cluster key, not name: 72 card names cover more than one card, and the
  // picker offers each separately.
  const activeCard = (): ArtCard | undefined => findArtCard(cards(), cardKey()) ?? cards()[0];

  onMount(() => {
    void loadTierFormats().catch(() => setError('Could not load formats.'));
    document.title = 'Pokémon TCG tier list maker | Ciphermaniac';
    restoreFromHash();
    onCleanup(installItemSortable({ onDrop: applyDrop, onTap: pickUp }));
    onCleanup(installRowSortable({ onReorder: ids => setTiers(list => withTierOrder(list, ids)) }));
    const onWidth = (event: MediaQueryListEvent): void => {
      setPhone(event.matches);
    };
    phoneQuery?.addEventListener('change', onWidth);
    onCleanup(() => phoneQuery?.removeEventListener('change', onWidth));
  });

  // Nothing is held on a pointer that drags, and a rotation to landscape must
  // not leave a tile picked up with no bar to put it down from.
  createEffect(() => {
    if (!phone()) {
      setHeld(null);
      setRanking(false);
    }
  });

  // The prompt that says what is held is a body-scoped class, because the tiers
  // it lights up are inside the board and the bar that cancels it is not.
  createEffect(() => {
    document.body.classList.toggle('tl-placing', held() !== null);
  });
  onCleanup(() => document.body.classList.remove('tl-placing'));

  createEffect(() => {
    document.body.classList.toggle('tl-labels', labels());
  });
  onCleanup(() => {
    document.body.classList.remove('tl-labels');
    document.body.style.removeProperty('--tl-item-h');
  });

  /**
   * Landing on a format with no card art has to put the view back to icons —
   * otherwise the board renders empty tiles and the toggle that would fix it is
   * gone with the format that offered it. An effect rather than a handler on
   * the picker: a shared link and the back button set the format too, and
   * neither goes through the picker.
   */
  createEffect(() => {
    if (mode() === 'previews' && !format().previews) {
      setMode('icons');
    }
  });

  // Re-measure whenever what a tile looks like changes.
  createEffect(() => {
    void mode();
    void labels();
    void items();
    measureTierTile(mode(), labels());
  });

  /**
   * A tap on a tile, which on a phone picks it up. Tapping the held tile again
   * puts it down: the same gesture undoes itself, so a mis-tap costs nothing.
   */
  function pickUp(itemId: string): void {
    if (!phone()) {
      return;
    }
    const next = held() === itemId ? null : itemId;
    setHeld(next);
    // The dock sits over the lower half of the screen, so the tier a tap is
    // headed for may be off it. Picking something up brings the board back.
    if (next) {
      document.querySelector('.tl-frame')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  /** Put an item at the end of a zone, which is where a tap means. */
  function placeAtEnd(itemId: string, zone: string): void {
    const index = (zone === TRAY ? split().tray : (split().buckets.get(zone) ?? [])).length;
    applyDrop({ itemId, zone, index });
  }

  /** A tap on a tier while a tile is held. Lands at the end of that tier. */
  function placeHeld(zone: string): void {
    const itemId = held();
    if (!itemId) {
      return;
    }
    setHeld(null);
    placeAtEnd(itemId, zone);
  }

  /** State is the authority; the sortable only proposes. */
  const applyDrop = (drop: ItemDrop): void => {
    // The tray's stored order is sparse: it renders unplaced items after it. Write the order
    // the user was looking at down first, or the drop index, which was counted
    // off the screen, gets clamped to a much shorter list.
    const trayOrder = drop.zone === TRAY ? split().tray.map(item => item.id) : null;
    setPlacement(map =>
      withDroppedItem(map, drop.itemId, drop.zone, trayOrder ? { index: drop.index, trayOrder } : drop.index)
    );
  };

  // -------------------------------------------------------------- content

  const { items, split, heldItem, editorTarget, canonicals, takenFormats } = useTierContent({
    mode,
    activeCard,
    archetypes: () => latestValue(archetypes),
    custom,
    customFormats,
    tiers,
    placement,
    held,
    editing,
    synonyms: () => latestValue(synonyms)
  });

  // -------------------------------------------------------------- state

  /** The row collapses first, so the rows below have something to follow. */
  function deleteTier(id: string): void {
    setEditing(null);
    // eslint-disable-next-line solid/reactivity -- deliberately late: the commit runs after the collapse animation, and must delete against the state as it is then, not as it was 140ms earlier
    collapseRow(id, () => {
      const next = withDeletedTier(tiers(), placement(), id);
      batch(() => {
        setTiers(next.tiers);
        setPlacement(next.placement);
      });
    });
  }

  function saveArchetype(draft: CustomArchetype): void {
    batch(() => {
      const existing = draft.id ? custom().find(c => c.id === draft.id) : null;
      if (existing) {
        setPlacement(map => withRenamedPlacement(map, existing.name, draft.name));
        setCustom(list => list.map(c => (c.id === draft.id ? { ...draft } : c)));
      } else {
        nextCustomId += 1;
        setCustom(list => [...list, { ...draft, id: nextCustomId }]);
      }
      setEditing(null);
    });
  }

  function deleteArchetype(id: number): void {
    batch(() => {
      const gone = custom().find(c => c.id === id);
      if (gone) {
        setPlacement(map => {
          const next = new Map(map);
          next.delete(gone.name);
          return next;
        });
        setCustom(list => list.filter(c => c.id !== id));
      }
      setEditing(null);
    });
  }

  function resetAll(): void {
    batch(() => {
      setPlacement(new Map());
      setTiers(defaultTiers());
      setEditing(null);
    });
  }

  // -------------------------------------------------------------- sharing

  function restoreFromHash(): void {
    const encoded = window.location.hash.replace(/^#l=/, '');
    if (!encoded || encoded === window.location.hash) {
      return;
    }
    const state = decodeShare(encoded);
    if (!state) {
      return;
    }
    setMode(state.mode);
    setTitle(state.title);
    setTiers(state.tiers);
    setPlacement(state.placement);
    setCustom(state.custom);
    setCustomFormats(state.formats);
    nextCustomId = Math.max(0, ...state.custom.map(c => c.id));
    if (state.mode === 'arts') {
      setCardKey(state.subject);
    } else if (state.subject) {
      setSearchParams({ format: state.subject });
    }
  }

  /** Puts the whole list in the address, so a reload or a shared link opens it again. */
  function keepInAddress(): string {
    const encoded = encodeShare({
      mode: mode(),
      subject: subjectOf(mode(), format(), activeCard()).id,
      title: title(),
      tiers: tiers(),
      placement: placement(),
      custom: custom(),
      formats: customFormats()
    });
    const url = `${window.location.origin}${window.location.pathname}${window.location.search}#l=${encoded}`;
    window.history.replaceState(null, '', url);
    return url;
  }
  const share = () => copyLink(keepInAddress());

  // -------------------------------------------------------------- export

  const { exportJpg } = useTierExport({
    board: () => board,
    keepInAddress,
    mode,
    activeCard,
    format,
    title,
    setShot,
    setHeld,
    setBusy,
    setError
  });

  return {
    setSearchParams,
    mode,
    setMode,
    format,
    labels,
    setLabelChoice,
    cards,
    browseCards,
    activeCard,
    setCardKey,
    phone,
    busy,
    resetAll,
    share,
    exportJpg,
    error,
    artCards,
    tiers,
    setTiers,
    split,
    title,
    setTitle,
    setBoard: (el: HTMLDivElement) => {
      board = el;
    },
    deleteTier,
    setEditing,
    heldItem,
    setHeld,
    setRanking,
    held,
    placeHeld,
    editorTarget,
    canonicals,
    editing,
    saveArchetype,
    deleteArchetype,
    ...formats,
    takenFormats,
    ranking,
    placeAtEnd,
    shot,
    setShot
  };
}

/**
 * Publish the height of a real tile so an empty tier reserves exactly the
 * room one will take, and the board does not jolt as the first tile lands.
 * Measured rather than hardcoded: it changes with the view, the label toggle,
 * and anything done to tile sizes later.
 *
 * Read on the next frame, not synchronously after a render — measuring
 * mid-layout under-reserves by a few pixels, which is the jolt this exists to
 * remove. Re-read once art lands, since a thumbnail with no intrinsic size
 * yet is shorter than the real thing.
 *
 * Seeded from NOMINAL_ITEM_H first: until the index lands there is nothing to
 * measure, and the board rendered its empty rows against the stylesheet's
 * 68px fallback, then snapped down by 32px — the largest shift on any tools
 * page. The seed lands within a pixel or two; the measurement takes it from
 * there.
 */
function measureTierTile(mode: TierMode, labels: boolean): void {
  document.body.style.setProperty('--tl-item-h', `${NOMINAL_ITEM_H[mode][labels ? 'labelled' : 'bare']}px`);
  const apply = (): void => {
    const tiles = document.querySelectorAll<HTMLElement>('.tl-tray .tl-item, .tl-board .tl-item');
    if (tiles.length === 0) {
      return;
    }
    const tallest = Math.max(...[...tiles].map(t => t.getBoundingClientRect().height));
    document.body.style.setProperty('--tl-item-h', `${Math.ceil(tallest)}px`);
  };
  requestAnimationFrame(() => requestAnimationFrame(apply));
  const art = document.querySelector<HTMLImageElement>('.tl-tray .tl-item img, .tl-board .tl-item img');
  if (art && !art.complete) {
    art.addEventListener('load', () => requestAnimationFrame(apply), { once: true });
  }
}

async function copyLink(url: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(url);
  } catch {
    // Clipboard denied: the URL is in the address bar either way.
  }
}

function useTierExport({
  board,
  keepInAddress,
  mode,
  activeCard,
  format,
  title,
  setShot,
  setHeld,
  setBusy,
  setError
}: {
  board: Accessor<HTMLDivElement | undefined>;
  keepInAddress: () => string;
  mode: Accessor<TierMode>;
  activeCard: Accessor<ArtCard | undefined>;
  format: Accessor<TierFormat>;
  title: Accessor<string>;
  setShot: (file: File) => void;
  setHeld: (id: null) => void;
  setBusy: (busy: boolean) => void;
  setError: (error: string | null) => void;
}) {
  function exportName(): string {
    const subject = subjectOf(mode(), format(), activeCard()).name;
    const slug = (title() || subject)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '');
    return `${slug || 'tier-list'}-tiers.jpg`;
  }

  /**
   * A desktop gets a download. A phone gets the image on screen, with the share
   * sheet behind a button: an in-app browser has nowhere to put a download and
   * navigates to the file instead, which reads as the page reloading. See `Shot`.
   */
  function deliver(file: File): void {
    if (isTouchDevice()) {
      setShot(file);
    } else {
      downloadBlob(file, file.name);
    }
  }

  async function exportJpg(): Promise<void> {
    const node = board();
    if (!node) {
      return;
    }
    // A held tile lights up every tier, and the export is the board itself.
    setHeld(null);
    setBusy(true);
    setError(null);
    try {
      // Wait for in-flight art before snapshotting, or the rasteriser races a
      // half-decoded thumbnail and bakes a blank tile into the image.
      await Promise.all(
        [...node.querySelectorAll('img')].map(img =>
          img.complete && img.naturalWidth > 0
            ? Promise.resolve()
            : new Promise<void>(resolve => {
                img.addEventListener('load', () => resolve(), { once: true });
                img.addEventListener('error', () => resolve(), { once: true });
              })
        )
      );
      const [{ domToBlob }, fontCssText] = await loadExporter();
      const dark = document.body.dataset.mode === 'dark';
      // Lets the stylesheet drop anything that is an editing affordance rather
      // than artwork — today just the masthead of an unnamed list.
      node.dataset.exporting = '';
      // The exported image is not the browser window, so it does not inherit
      // its width. See `exportFit`.
      const unfit = fitBoardForExport(node);
      const blob = await domToBlob(node, {
        type: 'image/jpeg',
        scale: EXPORT_SCALE,
        quality: 0.92,
        backgroundColor: dark ? '#25221f' : '#fbf5e6',
        font: { cssText: fontCssText },
        onEmbedNode: shrinkCardArt(node, EXPORT_SCALE)
      }).finally(() => {
        unfit();
        delete node.dataset.exporting;
      });
      deliver(new File([blob], exportName(), { type: 'image/jpeg' }));
    } catch (err) {
      console.error(err);
      setError(err instanceof Error ? err.message : 'Export failed.');
      // The message suggests a reload, which would otherwise clear the list.
      keepInAddress();
    } finally {
      setBusy(false);
    }
  }
  return { exportJpg };
}

function useTierContent({
  mode,
  activeCard,
  archetypes,
  custom,
  customFormats,
  tiers,
  placement,
  held,
  editing,
  synonyms
}: {
  mode: Accessor<TierMode>;
  activeCard: Accessor<ArtCard | undefined>;
  archetypes: Accessor<Awaited<ReturnType<typeof fetchFormatArchetypes>> | undefined>;
  custom: Accessor<CustomArchetype[]>;
  customFormats: Accessor<CustomFormat[]>;
  tiers: Accessor<Tier[]>;
  placement: Accessor<Placement>;
  held: Accessor<string | null>;
  editing: Accessor<EditSubject | null>;
  synonyms: Accessor<Awaited<ReturnType<typeof getSynonymDatabase>> | undefined>;
}) {
  const scrapedItems = createMemo<TierItem[]>(() => {
    // The online-meta index ships no `icons`; only event indexes do. The shared
    // resolver falls back to the committed override map so sprites appear on
    // every view rather than only on tournaments that predate nothing.
    const iconMap = getArchetypeIconMap();
    return (archetypes() ?? []).map(entry => ({
      id: entry.name,
      label: entry.label || entry.name,
      get kind() {
        return mode() === 'icons' ? ('icon' as const) : ('preview' as const);
      },
      icons: resolveArchetypeIcons(entry, iconMap),
      thumbs: entry.thumbnails ?? []
    }));
  });

  const customItems = createMemo<TierItem[]>(() => {
    return custom().map(c => ({
      id: c.name,
      label: c.name,
      get kind() {
        return mode() === 'icons' ? ('icon' as const) : ('preview' as const);
      },
      icons: c.icons,
      thumbs: c.cards,
      customId: c.id
    }));
  });

  const items = createMemo<TierItem[]>(() => {
    if (mode() === 'arts') {
      return (activeCard()?.arts ?? []).map(art => ({
        id: art.ref,
        label: `${art.set} ${art.number}`,
        kind: 'art' as const,
        set: art.set,
        number: art.number
      }));
    }
    return mode() === 'formats'
      ? [...FORMAT_ITEMS, ...customFormats().map(customFormatItem)]
      : [...scrapedItems(), ...customItems()];
  });

  // Names and colours do not affect placement. Keep redistribution tied to
  // the ordered IDs so typing in the tier editor does not rebuild every zone.
  const tierOrder = createMemo(tiers, undefined, {
    equals: (before, after) =>
      before.length === after.length && before.every((tier, index) => tier.id === after[index]?.id)
  });
  const split = createMemo(() => distribute(items(), tierOrder(), placement()));

  const heldItem = (): TierItem | undefined => {
    const id = held();
    return id === null ? undefined : items().find(item => item.id === id);
  };

  const editorTarget = createMemo<EditorTarget | null>(() => {
    const subject = editing();
    if (!subject) {
      return null;
    }
    if (subject.kind === 'tier') {
      const tier = tiers().find(t => t.id === subject.id);
      return tier ? { kind: 'tier', tier } : null;
    }
    if (subject.kind === 'format') {
      return { kind: 'format', draft: customFormats().find(c => c.id === subject.id) ?? null };
    }
    return { kind: 'archetype', draft: custom().find(c => c.id === subject.id) ?? null };
  });

  /** Names a format being added or renamed may not take: the list's and the other typed ones. */
  const takenFormats = createMemo<string[]>(() => {
    const subject = editing();
    const others = customFormats().filter(c => subject?.kind !== 'format' || c.id !== subject.id);
    return [...FORMAT_LABELS, ...others.map(c => c.name.toLowerCase())];
  });

  const canonicals = createMemo<CanonicalOption[]>(() => {
    const database = synonyms();
    if (!database?.canonicals) {
      return [];
    }
    return Object.entries(database.canonicals)
      .flatMap(([name, uid]) => {
        const parsed = parseCardUid(uid);
        return parsed ? [{ name, set: parsed.set, number: parsed.number }] : [];
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  });

  return { items, split, heldItem, editorTarget, canonicals, takenFormats };
}

export function TierListPage() {
  return renderTierList(useTierListPage());
}

function renderTierList(state: ReturnType<typeof useTierListPage>) {
  const {
    setSearchParams,
    mode,
    setMode,
    format,
    labels,
    setLabelChoice,
    cards,
    browseCards,
    activeCard,
    setCardKey,
    phone,
    busy,
    resetAll,
    share,
    exportJpg,
    error,
    artCards,
    tiers,
    setTiers,
    split,
    title,
    setTitle,
    deleteTier,
    setEditing,
    heldItem,
    setHeld,
    setRanking,
    held,
    placeHeld,
    editorTarget,
    canonicals,
    editing,
    saveArchetype,
    deleteArchetype,
    saveFormat,
    deleteFormat,
    takenFormats,
    ranking,
    placeAtEnd,
    shot,
    setShot
  } = state;
  return (
    <>
      <section class='hero'>
        <h1>Tier List Maker</h1>
      </section>

      <section class='tl-page'>
        <div class='tl-conf'>
          {/* Subject leads the row: what is being ranked decides what every
              control after it even means, so it is the first thing picked. */}
          <div class='segmented tl-subject' role='tablist' aria-label='Subject'>
            <For each={MODE_LABELS}>
              {option => (
                <button
                  type='button'
                  role='tab'
                  class={mode() === option.value || (option.value === 'icons' && mode() === 'previews') ? 'active' : ''}
                  aria-selected={mode() === option.value || (option.value === 'icons' && mode() === 'previews')}
                  onClick={() => setMode(option.value)}
                >
                  {option.label}
                </button>
              )}
            </For>
          </div>

          {/* A format tile carries its own name and needs no format picked,
              so the Formats tab drops the controls that only shape the
              other two. */}
          <Show when={mode() !== 'formats'}>
            <Show
              when={mode() === 'arts'}
              fallback={
                <select
                  class='select'
                  value={format().id}
                  onChange={e => setSearchParams({ format: e.currentTarget.value })}
                  aria-label='Format'
                >
                  <For each={FORMAT_GROUPS}>
                    {section => (
                      <optgroup label={section.label}>
                        <For each={tierFormats().filter(entry => entry.group === section.group)}>
                          {entry => <option value={entry.id}>{entry.label}</option>}
                        </For>
                      </optgroup>
                    )}
                  </For>
                </select>
              }
            >
              {/* One box, like the format select beside the other tab: it shows
                the card the board is ranking and turns into the search for
                the next one when focused. See Combo. */}
              <Combo
                placeholder='Search cards by name...'
                options={cards()}
                browse={browseCards()}
                label={c => c.name}
                weight={c => c.arts.length}
                selected={activeCard()}
                adorn={c => <CardImage set={c.arts[0]!.set} number={c.arts[0]!.number} size='xs' lazy skipR2 />}
                width='250px'
                onPick={c => setCardKey(c.key)}
              >
                {(card, query) => {
                  const [before, hit, after] = splitMatch(card.name, query);
                  return (
                    <>
                      <CardImage set={card.arts[0]!.set} number={card.arts[0]!.number} size='xs' lazy skipR2 />
                      <b>
                        {before}
                        <mark>{hit}</mark>
                        {after}
                      </b>
                      <span>{card.arts.length} arts</span>
                    </>
                  );
                }}
              </Combo>
            </Show>

            {/* Offering Previews on a format whose snapshot predates card art
              would be a toggle that changes nothing. */}
            <Show when={mode() !== 'arts' && format().previews}>
              <div class='segmented tl-artwork' role='tablist' aria-label='Archetype artwork'>
                <button
                  type='button'
                  role='tab'
                  class={mode() === 'icons' ? 'active' : ''}
                  aria-selected={mode() === 'icons'}
                  onClick={() => setMode('icons')}
                >
                  Icons
                </button>
                <button
                  type='button'
                  role='tab'
                  class={mode() === 'previews' ? 'active' : ''}
                  aria-selected={mode() === 'previews'}
                  onClick={() => setMode('previews')}
                >
                  Previews
                </button>
              </div>
            </Show>

            <button type='button' class='chip' aria-pressed={labels()} onClick={() => setLabelChoice(!labels())}>
              Labels
            </button>
          </Show>

          <span class='grow' />

          <Show when={!phone()}>
            <Actions busy={busy()} onReset={resetAll} onShare={() => void share()} onExport={() => void exportJpg()} />
          </Show>
        </div>

        <Show when={error()}>
          {message => (
            // Export's button is in reach from anywhere on the page, and this may be scrolled away.
            <p
              class='tl-error'
              role='alert'
              ref={el => requestAnimationFrame(() => el.scrollIntoView({ block: 'center' }))}
            >
              {message()}
            </p>
          )}
        </Show>

        <Show
          when={mode() !== 'arts' || cards().length > 0}
          fallback={
            <Show when={!artCards.loading} fallback={<Skeleton height='320px' />}>
              <EmptyState
                title='Card arts are not ready yet'
                description='The art-grouping job has not published its results. Archetype tier lists still work.'
              />
            </Show>
          }
        >
          <TierBoard
            tiers={tiers()}
            buckets={split().buckets}
            tray={split().tray}
            title={title()}
            boardRef={state.setBoard}
            onTitle={setTitle}
            onMove={(id, step) => animateRows(() => setTiers(list => withMovedTier(list, id, step)))}
            onDelete={deleteTier}
            onEditTier={id => setEditing({ kind: 'tier', id })}
            onEditItem={id => setEditing({ kind: mode() === 'formats' ? 'format' : 'archetype', id })}
            onAddTier={() => setTiers(withAddedTier)}
            onAddArchetype={
              mode() === 'arts'
                ? undefined
                : () => setEditing({ kind: mode() === 'formats' ? 'format' : 'archetype', id: null })
            }
            addLabel={mode() === 'formats' ? '+ Add format' : undefined}
            actions={
              phone() ? (
                <DockStrip
                  busy={busy()}
                  held={heldItem()?.label}
                  onCancel={() => setHeld(null)}
                  onReset={resetAll}
                  onShare={() => void share()}
                  onExport={() => void exportJpg()}
                />
              ) : undefined
            }
            onQuickRank={phone() ? () => setRanking(true) : undefined}
            held={held()}
            onPlaceHeld={placeHeld}
          />
        </Show>
      </section>

      {/* Unkeyed: the popover stays mounted across edits to its subject, so a
          rename does not tear down the input the user is typing into. */}
      <Show when={editorTarget()}>
        {target => (
          <Editor
            target={target()}
            sprites={SPRITES}
            canonicals={canonicals()}
            onTierChange={patch => {
              const subject = editing();
              if (subject?.kind === 'tier') {
                setTiers(list => withEditedTier(list, subject.id, patch));
              }
            }}
            onArchetypeSave={saveArchetype}
            onArchetypeDelete={deleteArchetype}
            takenFormats={takenFormats()}
            onFormatSave={saveFormat}
            onFormatDelete={deleteFormat}
            onClose={() => setEditing(null)}
          />
        )}
      </Show>

      <Show when={ranking()}>
        <QuickRank
          items={split().tray}
          tiers={tiers()}
          onPlace={(itemId, tierId) => placeAtEnd(itemId, tierId)}
          onClose={() => setRanking(false)}
        />
      </Show>

      <Show when={shot()} keyed>
        {file => <Shot file={file} onClose={() => setShot(null)} />}
      </Show>
    </>
  );
}
