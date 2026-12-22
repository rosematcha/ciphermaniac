import {
  type ArchetypeUsageRow,
  averageCopies,
  conversionCaveats as buildCaveats,
  buildUsageRowsFromIndex,
  emptyDescription as emptyStateDescription,
  findCardInArchetypeReport,
  findConversionStat,
  isBannedCard,
  resolvePriceEntry,
  supportsConversion
} from './cardPage/model';
import { A, useNavigate, useParams, useSearchParams } from '@solidjs/router';
import { createEffect, createMemo, createResource, createSignal, For, on, onCleanup, onMount, Show } from 'solid-js';
import {
  type Day2CardStat,
  fetchArchetype,
  fetchArchetypes,
  fetchCardUsage,
  fetchDay2CardStats,
  fetchFormatBanlist,
  fetchMaster,
  fetchPrices,
  fetchPrintPrices,
  findCardBySetNumberCanonical,
  resolveCanonicalSetNumber
} from '../lib/data';
import { fetchArchive, findArchivedCard } from '../lib/data/archive';
import { fetchCardHistory } from '../lib/data/history';
import { getSynonymDatabase } from '../utils/cardSynonyms';
import {
  canonicalizeVariant,
  getCanonicalCardFromData,
  itemUid,
  type SynonymDatabase
} from '../../shared/data/cardIdentity.js';
import { cardTitle } from '../../shared/pageMeta';
import { useTournament } from '../lib/tournamentContext';
import { History } from './history/History';
import { createHistoryNavigation, type HistoryNavigation, navHeight } from './history/landing';
import { historyHref, type HistoryView, historyView, type Place } from './history/model';
import '../styles/pages/cards.css';
import { latestValue, resolved } from '../lib/resource';
import type { CardItem } from '../types';
import { Badge } from '../components/Badge';
import { nameFromTournamentKey } from '../lib/format';
import { buildPrintingRows, formatPrintPrice, type PrintingRow, withPrintOrder } from '../utils/printings';
import { Skeleton } from '@ciphermaniac/design/components/Skeleton';
import { EmptyState } from '../components/EmptyState';
import { CardImage, printOnR2 } from '../components/CardImage';
import { FanTranslationCredited } from '../components/FanTranslationCredit';
import { isJapanOnlySet } from '../../shared/data/japanOnlyCards';
import { InfoTip } from '@ciphermaniac/design/components/InfoTip';
import { mapWithConcurrency } from '../lib/concurrency';
import { isJokeMode, JOKE_PARAM } from '../lib/jokeMode';
import { tcgplayerAffiliateUrl } from '../utils/tcgplayer';
import { decodeListIndex, fetchListIndex } from '../lib/data/lists';
import { PlayedIn } from './cardPage/PlayedIn';
import { ArchiveBanner } from '../components/ArchiveBanner';
import { pinReachable } from '../lib/stickyRail';
import { barRows, type CardList, copyRows, listsForCard, singleEvent } from './cardPage/playedInModel';
import { CopyStrip } from './cardPage/CopyStrip';

const CONVERSION_INTRO = 'Share of the Day 1 decks playing this card that advanced to Day 2.';
const AFFILIATE_DISCLOSURE = 'Ciphermaniac may earn a commission from purchases through this TCGplayer link.';

/**
 * /cards/[set]/[number] — full page detail for a single card.
 * Mirrors Limitless URL structure (e.g., /cards/MEG/114 for Boss's Orders).
 */
export function CardPage() {
  const params = useParams<{ set: string; number: string }>();
  const navigate = useNavigate();
  const { tournament } = useTournament();
  const [master] = createResource(tournament, fetchMaster);
  const [prices] = createResource(fetchPrices);
  // Synonym DB for cluster-aware joins: a rebaked event's master/usage/conversion
  // key by a rolling-canonical print, while the URL, prices, and deck-filter keys
  // use the global canonical — resolving both sides through this DB aligns them.
  const [synonymDb] = createResource(() => getSynonymDatabase());
  const db = (): SynonymDatabase | null => synonymDb() ?? null;
  // The printings strip's per-print prices, fetched alongside the rest.
  const [printPrices] = createResource(fetchPrintPrices);
  // Non-suspending reads (see lib/resource.ts). Master/prices are
  // tournament-scoped, so keep the last value while a refetch is in flight;
  // the per-card fan-out below uses `resolved` so a param change shows the
  // skeleton instead of the previous card's data.
  const masterData = () => latestValue(master);
  const pricesData = () => latestValue(prices);
  const liveCard = createMemo<CardItem | undefined>(() => {
    const items = masterData()?.items;
    if (!items) {
      return undefined;
    }
    return findCardBySetNumberCanonical(items, params.set, params.number, db());
  });

  // Deferred: the archive only matters when the selected report lacks this
  // card, so fetch it only once the live report has loaded without it. A falsy
  // source keeps createResource idle; a missing file reads as "not archived".
  const [archive] = createResource(() => (masterData() && !liveCard() ? 'fallback' : undefined), fetchArchive);

  // If the URL points at a non-canonical printing (reprint) and the master
  // lookup misses, resolve via the synonym DB and redirect to the canonical
  // URL. Mirrors the edge redirect in `functions/cards/[set]/[number].ts` for
  // SPA navigations. While the lookup is in flight, `canonicalPending` is true
  // so the page shows the loading skeleton instead of the "no card found"
  // empty state.
  const [canonicalPending, setCanonicalPending] = createSignal(false);
  createEffect(() => {
    const items = masterData()?.items;
    const reqSet = params.set;
    const reqNumber = params.number;
    if (!items) {
      setCanonicalPending(false);
      return;
    }
    if (liveCard()) {
      setCanonicalPending(false);
      return;
    }
    setCanonicalPending(true);
    resolveCanonicalSetNumber(reqSet, reqNumber)
      .then(canonical => {
        // Bail out if the user navigated away in the meantime.
        if (reqSet !== params.set || reqNumber !== params.number) {
          return;
        }
        if (canonical) {
          navigate(`/cards/${canonical.set}/${canonical.number}${location.search}`, { replace: true });
        }
      })
      .catch(() => null)
      .finally(() => {
        if (reqSet === params.set && reqNumber === params.number) {
          setCanonicalPending(false);
        }
      });
  });

  // Archive fallback. Fires only when live + canonical paths have both come up
  // empty: a card the archive recorded renders from the report it names. Null for a
  // live card.
  const archiveEvent = createMemo<string | null>(() => {
    if (liveCard() || canonicalPending()) {
      return null;
    }
    const payload = resolved(archive);
    return payload ? findArchivedCard(payload, params, tournament()) : null;
  });
  const [archiveMaster] = createResource(archiveEvent, fetchMaster);
  const archiveMasterData = () => resolved(archiveMaster);
  const archiveCard = createMemo<CardItem | undefined>(() => {
    // An idle resource keeps its last value, so without the event gate a
    // navigation would look the next card up in the previous card's event.
    const items = archiveEvent() ? archiveMasterData()?.items : undefined;
    return items && findCardBySetNumberCanonical(items, params.set, params.number, db());
  });

  // The card actually rendered: live wins; the archive's report fills in
  // when there is no live entry for this canonical set/number.
  const card = createMemo<CardItem | undefined>(() => liveCard() ?? archiveCard());

  // Population behind the card's rank, taken from the same report the card came
  // from so "#30 of 944" stays internally consistent. Null in either report's
  // loading gap, which falls the rank display back to a bare "#30".
  const rankTotal = createMemo<number | null>(() => {
    const items = liveCard() ? masterData()?.items : archiveMasterData()?.items;
    return items ? items.length : null;
  });

  // Empty-state copy reflects the active scope: the online meta has its rolling
  // 14-day caveat, but a specific event should name that event instead.
  const emptyDescription = createMemo<string>(() => emptyStateDescription(tournament()));

  // Tournament key threaded into the archetype fan-out below. When the page is
  // rendering an archived card, point downstream fetches at its report so
  // "Where it's played" shows that report's archetypes, not the current ones.
  const effectiveTournament = createMemo<string>(() => archiveEvent() ?? tournament());

  // `prices.json` keys are the CURRENT global canonical UID (the producer
  // resolves through synonyms), but `card` may now be a rolling-canonical print.
  // Try the card's own UID first, then its resolved global canonical.
  const globalCardUid = createMemo<string | null>(() => {
    const c = card();
    if (!c) {
      return null;
    }
    return getCanonicalCardFromData(db(), itemUid(c));
  });

  // The printings strip owns the ephemeral hover/pin interaction, but the
  // selected print belongs here: its market price is fetched alongside the URL
  // card's data.
  const [previewPrint, setPreviewPrint] = createSignal<PrintingRow | null>(null);
  createEffect(
    on(
      () => {
        const c = card();
        return c ? itemUid(c) : null;
      },
      () => setPreviewPrint(null),
      { defer: true }
    )
  );

  const pagePriceEntry = createMemo(() =>
    resolvePriceEntry(card(), pricesData() ?? null, { selected: null, globalUid: globalCardUid() })
  );
  const priceEntry = createMemo(() =>
    resolvePriceEntry(card(), pricesData() ?? null, { selected: previewPrint(), globalUid: globalCardUid() })
  );

  // Per-archetype usage: list every archetype that plays this card, with its
  // inclusion rate + average copy count. Fast path loads the precomputed
  // `cardUsage.json` inverted index in a single request; tournaments
  // built before that file existed (404) fall back to the per-archetype fan-out
  // (small JSON files R2 serves cached; `fetchJson` dedupes within a session).
  const [archetypeIndex] = createResource(effectiveTournament, fetchArchetypes);
  const archetypeIndexData = () => latestValue(archetypeIndex);
  // cardUsage.json is this page's largest payload and depends only on the
  // tournament, so fire it in its own resource immediately — gating it behind
  // the (tiny) archetype index serialized the two fetches and added a full
  // RTT before the big download even started. `null` doubles as the 404
  // signal that sends the joiner below down the per-archetype fallback.
  const [cardUsage] = createResource(effectiveTournament, t => fetchCardUsage(t).catch(() => null));
  const [archetypeUsage] = createResource(
    () => {
      const c = card();
      const list = archetypeIndexData();
      const t = effectiveTournament();
      if (!c || !list || cardUsage.loading) {
        return null;
      }
      return { card: c, list, tournament: t, usage: cardUsage() ?? null, database: db() };
    },
    async ({ card, list, tournament, usage, database }) => {
      if (usage) {
        return buildUsageRowsFromIndex(usage, list, card, database);
      }
      const results = await mapWithConcurrency(list, 6, async (entry): Promise<ArchetypeUsageRow | null> => {
        try {
          const report = await fetchArchetype(tournament, entry.name);
          const item = findCardInArchetypeReport(report, card);
          if (!item) {
            return null;
          }
          return { entry, item, report };
        } catch {
          return null;
        }
      });
      return results.filter((r): r is ArchetypeUsageRow => r !== null);
    }
  );
  const archetypeUsageData = () => resolved(archetypeUsage);

  // The lists behind those rows. `lists.json` is one object per report, so it
  // is fetched once per tournament and decoded once per synonym DB; events
  // built before it existed have none (null), and the block falls
  // back to the copy split's deep links. It is the page's largest download, so
  // when the usage index already counts the lists per finish tier, it waits
  // until a row is opened.
  const [listsWanted, setListsWanted] = createSignal(false);
  const usageCountsLists = () => Boolean(resolved(cardUsage)?.tiers);
  const [listIndex] = createResource(
    () => (cardUsage.loading || (usageCountsLists() && !listsWanted()) ? null : effectiveTournament()),
    t => fetchListIndex(t).catch(() => null)
  );
  // Absence is only claimed once the usage file has answered too.
  const usagePending = () =>
    archetypeUsage.loading || archetypeIndex.loading || cardUsage.loading || (!usageCountsLists() && listIndex.loading);
  const listRecords = createMemo(() => {
    const payload = resolved(listIndex);
    return payload ? decodeListIndex(payload, db()) : null;
  });
  const cardLists = createMemo<CardList[] | null>(() => {
    const records = listRecords();
    return records ? listsForCard(records, globalCardUid()) : null;
  });
  const oneEvent = createMemo(() => singleEvent(listRecords() ?? []));

  // Day 1 → Day 2 conversion for the card, scoped to the active tournament.
  // Skipped for the Online Meta, which has no single Day 2 cut (rolling 14-day
  // window). There `fetchDay2CardStats` has nothing to read, so we don't even
  // fire the request — the row is simply hidden.
  const [day2Stats] = createResource(
    () => {
      const t = effectiveTournament();
      return supportsConversion(t) ? t : null;
    },
    t => fetchDay2CardStats(t)
  );
  const day2StatsData = () => resolved(day2Stats);
  const conversionStat = createMemo<Day2CardStat | undefined>(() => findConversionStat(day2StatsData(), card(), db()));

  const [history] = createResource(globalCardUid, fetchCardHistory);
  const historyRows = createMemo(() => historyView(resolved(history), effectiveTournament()));
  // A row lands on the first section that isn't History: Copies per deck, or
  // Played in for a card whose report has no copy counts.
  const navigation = createHistoryNavigation({
    report: effectiveTournament,
    // Played in counts too: without its rows the page can be too short to reach the spot.
    loading: () => master.loading || archiveMaster.loading || day2Stats.loading || history.loading || usagePending(),
    spot: () => document.querySelector<HTMLElement>('.card-page-right > .card-section:not(.card-history) h3')
  });

  const setNumber = () => `${params.set.toUpperCase()}/${params.number}`;

  // Reacts to route changes too — a run-once title would leave card A's name
  // up after navigating to a loading/missing card B.
  createEffect(() => {
    const [set, number] = canonicalizeVariant(params.set, params.number);
    document.title = cardTitle(card()?.name ?? null, set ?? '', number ?? '');
  });

  return (
    <>
      <Show
        when={card()}
        fallback={
          <Show
            when={
              masterData() &&
              !liveCard() &&
              !canonicalPending() &&
              !archive.loading &&
              (archiveEvent() === null || (!archiveMaster.loading && !archiveCard()))
            }
            fallback={<CardPageSkeleton />}
          >
            <EmptyState
              title={`No card found at ${setNumber()}.`}
              description={emptyDescription()}
              actions={
                <A href='/cards' class='btn btn-secondary'>
                  Back to all cards
                </A>
              }
            />
          </Show>
        }
      >
        <CardPageBody
          card={card()!}
          db={db()}
          prints={resolved(printPrices)}
          setNumber={setNumber()}
          previewPrint={previewPrint()}
          onPreview={setPreviewPrint}
          pagePrice={pagePriceEntry()?.price ?? null}
          priceEntry={priceEntry()}
          conversion={conversionStat()}
          archetypeUsage={archetypeUsageData()}
          archetypeUsageLoading={usagePending()}
          lists={cardLists()}
          listsLoading={listIndex.loading}
          onWantLists={() => setListsWanted(true)}
          oneEvent={oneEvent()}
          cardUid={globalCardUid()}
          tournament={effectiveTournament()}
          archivedFrom={archiveEvent()}
          rankTotal={rankTotal()}
          history={historyRows()}
          historyLoading={history.loading}
          historyHref={place => historyHref(`/cards/${params.set}/${params.number}`, place.key)}
          navigation={navigation}
          waiting={navigation.chosen() !== null && master.loading}
        />
      </Show>
    </>
  );
}

function CardPageBody(props: {
  card: CardItem;
  db: SynonymDatabase | null;
  /** Per-print prices; null when the release keeps them in `db`. */
  prints: Record<string, number | null> | null | undefined;
  setNumber: string;
  previewPrint: PrintingRow | null;
  onPreview: (print: PrintingRow | null) => void;
  pagePrice: number | null;
  priceEntry: { price?: number; tcgPlayerId?: string } | null;
  conversion: Day2CardStat | undefined;
  archetypeUsage: ArchetypeUsageRow[] | null | undefined;
  archetypeUsageLoading: boolean;
  lists: CardList[] | null;
  listsLoading: boolean;
  onWantLists: () => void;
  oneEvent: boolean;
  cardUid: string | null;
  tournament: string;
  /** Key of the report the archive opened the card from, when it is not in the selected report. */
  archivedFrom: string | null;
  rankTotal: number | null;
  history: HistoryView | null;
  historyLoading: boolean;
  historyHref: (place: Place) => string;
  navigation: HistoryNavigation;
  /** A History row was chosen, and the figures on screen are still the last report's. */
  waiting: boolean;
}) {
  // Caveats that make the conversion rate less trustworthy. A card played by
  // nearly the whole field just tracks the field's overall Day 2 rate, and a
  // card seen in a handful of decks is too small a sample to read into.
  const conversionCaveats = createMemo<string[]>(() => buildCaveats(props.card, props.conversion));
  const [banlist] = createResource(() => props.tournament, fetchFormatBanlist);
  const banned = () => isBannedCard(props.card, resolved(banlist) ?? [], props.db);
  const avgCopies = createMemo(() => averageCopies(props.card));
  // A count picked in Copies per deck re-ranks Played in by lists at that count,
  // which needs the list index.
  const [copies, setCopies] = createSignal<number | null>(null);
  const copyCounts = () => copyRows(props.card, true);
  const pickCopies = (count: number) => {
    setCopies(c => (c === count ? null : count));
    props.onWantLists();
  };

  // Printings strip: every printing in this card's reprint cluster, with the
  // per-print prices the synonym producer scrapes — plus, on September 10th or
  // under `?j=1`, one printing that was never printed. See lib/jokeMode.
  // Older releases carry those prices in the synonym database itself. Until
  // they arrive the strip shows every printing unpriced, in release order, so
  // it keeps its space and its order.
  const [searchParams] = useSearchParams();
  const joke = createMemo(() => isJokeMode(searchParams[JOKE_PARAM]));
  const orderedDb = createMemo(() => withPrintOrder(props.db, props.prints ?? props.db?.prints));
  const printings = createMemo<PrintingRow[]>(() => buildPrintingRows(orderedDb(), itemUid(props.card), joke()));

  // The rail is sticky by its top edge; with thirteen printings it outgrows a
  // laptop window, so pin it by whichever edge keeps all of it reachable.
  let rail: HTMLDivElement | undefined;
  onMount(() => {
    if (!rail) {
      return;
    }
    onCleanup(pinReachable(rail, () => navHeight() + 16));
  });
  const history = () => (
    <Show when={props.history}>
      {view => (
        <div class='card-section card-history'>
          <h3>History</h3>
          <History view={view()} href={props.historyHref} onGo={props.navigation.go} left={props.navigation.left()} />
        </div>
      )}
    </Show>
  );
  return (
    <FanTranslationCredited when={isJapanOnlySet(props.card.set)}>
      <div class='card-page-hero'>
        <div class='title-block'>
          <h1>{props.card.name}</h1>
          <div class='card-meta-row'>
            <Show when={props.card.category && !props.card.trainerType}>
              <Badge>{categoryToBadge(props.card.category!)}</Badge>
            </Show>
            <Show when={props.card.trainerType}>
              <Badge>{props.card.trainerType!}</Badge>
            </Show>
            <Show when={props.card.regulationMark}>
              <Badge variant='regulation'>Reg {props.card.regulationMark}</Badge>
            </Show>
            <Show when={banned()}>
              <Badge>Banned in {nameFromTournamentKey(props.tournament)}</Badge>
            </Show>
            <span class='sep'>·</span>
            <span>
              {props.card.set} · #{props.card.number}
            </span>
          </div>
        </div>
      </div>

      <Show when={props.archivedFrom}>{event => <ArchiveBanner event={event()} />}</Show>

      <div class='card-page-grid'>
        <div class='card-page-left' ref={rail}>
          <CardHeroArt card={props.card} shown={props.previewPrint} />

          <div class='stats-list'>
            <div class='stat-row stat-row--lead'>
              <span class='stat-label'>
                Inclusion
                <InfoTip label='Share of decks playing at least one copy of this card.'>
                  <p>Share of decks playing at least one copy of this card.</p>
                </InfoTip>
              </span>
              <span class='stat-value'>{props.card.pct.toFixed(1)}%</span>
            </div>
            <Show when={props.conversion}>
              <div class='stat-row'>
                <span class='stat-label'>Conversion</span>
                <span class='stat-value'>
                  {props.conversion!.conversion.toFixed(1)}%
                  <InfoTip label={[CONVERSION_INTRO, ...conversionCaveats()].join(' ')}>
                    <p>{CONVERSION_INTRO}</p>
                    <For each={conversionCaveats()}>{note => <p>{note}</p>}</For>
                  </InfoTip>
                </span>
              </div>
            </Show>
            <Show when={avgCopies() !== null}>
              <div class='stat-row'>
                <span class='stat-label'>Avg copies</span>
                <span class='stat-value'>{avgCopies()!.toFixed(2)}</span>
              </div>
            </Show>
            <Show when={props.card.rank}>
              <div class='stat-row'>
                <span class='stat-label'>Rank</span>
                <span class='stat-value'>
                  #{props.card.rank}
                  <Show when={props.rankTotal}>
                    <span class='stat-rank-total'>of {props.rankTotal!.toLocaleString()}</span>
                  </Show>
                </span>
              </div>
            </Show>
            <Show when={props.priceEntry?.price !== undefined && props.priceEntry?.price !== null}>
              <div class='stat-row'>
                <span class='stat-label'>
                  Market price
                  <Show when={props.archivedFrom}>
                    <span class='stat-note'>current</span>
                  </Show>
                </span>
                <span class='stat-value stat-value--price'>
                  <Show when={props.priceEntry?.tcgPlayerId} fallback={<>${props.priceEntry!.price!.toFixed(2)}</>}>
                    <a
                      class='price-link'
                      href={tcgplayerAffiliateUrl(`https://www.tcgplayer.com/product/${props.priceEntry!.tcgPlayerId}`)}
                      target='_blank'
                      rel='noopener sponsored'
                      title={AFFILIATE_DISCLOSURE}
                    >
                      ${props.priceEntry!.price!.toFixed(2)} →
                    </a>
                  </Show>
                </span>
              </div>
            </Show>
          </div>

          <Show when={printings().length > 1}>
            <PrintingsStrip prints={printings()} pagePrice={props.pagePrice} onSelect={props.onPreview} />
          </Show>
        </div>

        <div class='card-page-right'>
          <Show when={props.archivedFrom}>
            <Show when={!props.historyLoading} fallback={<Skeleton height='180px' />}>
              {history()}
            </Show>
          </Show>
          <Show when={props.card.dist && props.card.dist.length > 0}>
            <div class='card-section' classList={{ 'is-waiting': props.waiting }} aria-busy={props.waiting}>
              <h3>Copies per deck</h3>
              <CopyStrip
                rows={copyCounts()}
                bar={barRows(copyCounts(), props.card.total)}
                total={props.card.total}
                picked={copies()}
                onPick={pickCopies}
              />
            </div>
          </Show>

          <Show when={!props.archetypeUsageLoading} fallback={<Skeleton height='220px' />}>
            <Show
              when={props.archetypeUsage && props.archetypeUsage.length > 0}
              fallback={
                <div class='card-section'>
                  <h3>Played in</h3>
                  <EmptyState
                    title='Not seen in any tracked archetype.'
                    description="This card appears in the master report but isn't currently associated with an archetype's deck list."
                  />
                </div>
              }
            >
              <PlayedIn
                rows={props.archetypeUsage!}
                lists={props.lists}
                listsLoading={props.listsLoading}
                onWantLists={props.onWantLists}
                copies={copies()}
                oneEvent={props.oneEvent}
                card={props.card}
                cardUid={props.cardUid}
                db={props.db}
                tournament={props.tournament}
              />
            </Show>
            <Show when={!props.archivedFrom}>{history()}</Show>
          </Show>
        </div>
      </div>
    </FanTranslationCredited>
  );
}

/**
 * Hero art for the card page. Shows the print in the URL unless the printings
 * strip has one selected, in which case that printing's art stands in — the
 * figures around it still belong to the URL's print.
 */
function CardHeroArt(props: { card: CardItem; shown: PrintingRow | null }) {
  const set = () => props.shown?.set ?? props.card.set!;
  const number = (): string | number => props.shown?.number ?? props.card.number!;
  return (
    <div class='card-image-real'>
      <Show
        when={props.card.set && props.card.number !== undefined}
        fallback={
          <div class='card-image-fallback' style={{ 'aspect-ratio': '5 / 7' }}>
            <div class='card-image-fallback-inner'>
              <div class='set'>{props.card.set ?? '—'}</div>
              <div class='number'>#{props.card.number ?? '—'}</div>
            </div>
          </div>
        }
      >
        {/* skipR2: a selected printing may be one the conversion pipeline never
            covered, so go to the origin unless the mirror says it has it. */}
        <CardImage
          set={set()}
          number={number()}
          size='lg'
          sizes='(max-width: 760px) 240px, 300px'
          lazy={false}
          skipR2={Boolean(props.shown) && !printOnR2(set(), number())}
          alt={`${props.card.name} card`}
        />
      </Show>
    </div>
  );
}

/**
 * Printings strip (left rail): one frame per printing in the card's reprint
 * cluster, in release order, with the shown print outlined. Hovering or
 * focusing a frame previews its art and price; a click pins that preview until
 * the frame is clicked again. The page's print uses the Market price row's
 * figure so the two sources never disagree by a few cents.
 *
 * On phones the frames are one row that scrolls sideways (see cards.css),
 * opened on the page's print and faded on an edge with printings past it.
 *
 * Frames and the selection are keyed by printing UID, so prices that land
 * later fill in without remounting or unpinning a frame, or taking its focus.
 */
function PrintingsStrip(props: {
  prints: PrintingRow[];
  pagePrice: number | null;
  onSelect: (print: PrintingRow | null) => void;
}) {
  const framePrice = (p: PrintingRow): number | null => (p.isPage ? (props.pagePrice ?? p.price) : p.price);
  const rows = createMemo(() => new Map(props.prints.map(p => [p.uid, p])));
  const order = () => props.prints.map(p => p.uid);
  const [pinned, setPinned] = createSignal<string | null>(null);
  const [hovered, setHovered] = createSignal<string | null>(null);
  const pagePrint = () => props.prints.find(p => p.isPage) ?? props.prints[0];
  const activePrint = createMemo(() => rows().get(hovered() ?? pinned() ?? '') ?? pagePrint());
  const isShown = (uid: string): boolean => activePrint().uid === uid;
  // A memo, so the reset below follows a change of card and not each new row list.
  const pageUid = createMemo(() => pagePrint().uid);

  // On phones the frames are one scrolling row: open it on the page's print.
  let row: HTMLDivElement | undefined;
  createEffect(
    on(pageUid, () => {
      setPinned(null);
      setHovered(null);
      if (row) {
        centerFrame(row, order().indexOf(pageUid()));
      }
    })
  );
  onMount(() => {
    const sync = () => row && featherEdges(row);
    window.addEventListener('resize', sync);
    onCleanup(() => window.removeEventListener('resize', sync));
  });

  createEffect(() => {
    const active = activePrint();
    props.onSelect(active.uid === pagePrint().uid ? null : active);
  });

  const pin = (uid: string) => {
    setPinned(current => (current === uid ? null : uid));
  };

  return (
    <div class='card-section printings-strip'>
      <h3>
        Printings <span class='count'>{props.prints.length}</span>
      </h3>
      <div
        class='ps-frames'
        ref={row}
        onScroll={event => featherEdges(event.currentTarget)}
        onMouseLeave={() => setHovered(null)}
      >
        <For each={order()}>
          {uid => {
            const p = () => rows().get(uid)!;
            return (
              <button
                type='button'
                class='ps-frame'
                classList={{ pinned: isShown(uid) }}
                aria-pressed={isShown(uid)}
                aria-label={`Show the ${p().set} ${p().number} art · ${formatPrintPrice(framePrice(p()))}`}
                title={`${p().set} ${p().number} · ${formatPrintPrice(framePrice(p()))}`}
                onMouseEnter={() => setHovered(uid)}
                onFocus={() => setHovered(uid)}
                onBlur={() => setHovered(null)}
                onClick={() => pin(uid)}
              >
                <CardImage
                  set={p().set}
                  number={p().number}
                  size='xs'
                  alt=''
                  skipR2={!printOnR2(p().set, p().number)}
                />
              </button>
            );
          }}
        </For>
      </div>
    </div>
  );
}

/** Widest edge fade on the phone printings row, in px. */
const FADE_PX = 48;

/**
 * Fades each edge of a scrolling row by the distance left to scroll that way,
 * up to FADE_PX, so a fade shrinks away as the row reaches its end. A row that
 * doesn't overflow (the desktop grid) gets no fade.
 */
function featherEdges(row: HTMLElement): void {
  const fade = (left: number) => Math.round(Math.min(FADE_PX, Math.max(0, left)));
  const start = fade(row.scrollLeft);
  const end = fade(row.scrollWidth - row.clientWidth - row.scrollLeft);
  row.classList.toggle('is-feathered', start + end > 0);
  row.style.setProperty('--fade-start', `${start}px`);
  row.style.setProperty('--fade-end', `${end}px`);
}

/** Scrolls a row so its index-th child sits in the middle, then fades its edges. */
function centerFrame(row: HTMLElement, index: number): void {
  const frame = row.children[index];
  if (frame) {
    const r = row.getBoundingClientRect();
    const f = frame.getBoundingClientRect();
    row.scrollLeft += f.left - r.left - (r.width - f.width) / 2;
  }
  featherEdges(row);
}

function categoryToBadge(category: string): string {
  const main = category.split('/')[0] ?? category;
  return main.charAt(0).toUpperCase() + main.slice(1);
}

function CardPageSkeleton() {
  return (
    <>
      <div class='card-page-hero'>
        <div class='title-block'>
          <Skeleton width='240px' height='32px' />
          <Skeleton width='200px' height='14px' />
        </div>
      </div>
      <div class='card-page-grid'>
        <div class='card-page-left'>
          <Skeleton height='350px' />
          <Skeleton height='180px' />
        </div>
        <div class='card-page-right'>
          <Skeleton height='200px' />
          <Skeleton height='180px' />
        </div>
      </div>
    </>
  );
}
