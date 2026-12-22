import { createMemo, createResource, For, type JSX, Show } from 'solid-js';
import { A } from '@solidjs/router';
import { Skeleton } from '@ciphermaniac/design/components/Skeleton';
import {
  fetchArchetypes,
  fetchConversionIndex,
  fetchMeta,
  fetchParticipants,
  getArchetypeIconMap,
  prettyTournamentName,
  resolveArchetypeIcons,
  tournamentDate
} from '../../lib/data';
import { resolved } from '../../lib/resource';
import { formatRecord, shortDateParts } from '../../lib/format';
import { scopeParam } from '../../lib/scopeUrl';
import { ArchetypeIcons } from '../../components/ArchetypeIcon';
import { CardStack } from '../../components/CardImage';
import type { ArchetypeIndexEntry, TournamentParticipant } from '../../types';
import { buildEventStories, type EventStory, type StoryKind } from './eventStories';
import '../../styles/pages/home.css';

/** A deck's art (from either index) and a page that exists for it, if any. */
interface DeckRef {
  entry: ArchetypeIndexEntry | undefined;
  href: string | undefined;
}
type Lookup = (deck: string | null | undefined) => DeckRef;

const normalize = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '');

function byName(list: ArchetypeIndexEntry[]): Map<string, ArchetypeIndexEntry> {
  const map = new Map<string, ArchetypeIndexEntry>();
  for (const a of list) {
    for (const name of [a.label || a.name, a.name]) {
      if (!map.has(normalize(name))) {
        map.set(normalize(name), a);
      }
    }
  }
  return map;
}

/**
 * Deck name → art and link. Art prefers the online meta, which carries
 * thumbnails. A link only goes where the deck has a page: the online meta's
 * when the page is on the online scope, otherwise the event's own, so it never
 * opens an archetype missing from its scope (a missing release body reloads).
 */
function buildLookup(
  online: ArchetypeIndexEntry[],
  event: ArchetypeIndexEntry[],
  eventKey: string,
  linkOnline: boolean
): Lookup {
  const onlineByName = byName(online);
  const eventByName = byName(event);
  const scope = `?scope=${encodeURIComponent(scopeParam(eventKey) ?? '')}`;
  return deck => {
    const onlineHit = deck ? onlineByName.get(normalize(deck)) : undefined;
    const eventHit = deck ? eventByName.get(normalize(deck)) : undefined;
    let href: string | undefined;
    if (linkOnline && onlineHit) {
      href = `/archetypes/${encodeURIComponent(onlineHit.name)}`;
    } else if (eventHit) {
      href = `/archetypes/${encodeURIComponent(eventHit.name)}${scope}`;
    }
    return { entry: onlineHit ?? eventHit, href };
  };
}
const profileHref = ({ playerRef }: TournamentParticipant) =>
  playerRef ? `/players/${encodeURIComponent(playerRef)}` : undefined;
const deckIcons = (deck: string, a: ArchetypeIndexEntry | undefined) =>
  resolveArchetypeIcons(a ?? { label: deck }, getArchetypeIconMap());
const whole = (n: number) => `${Math.round(n)}%`;

const STORY_LABEL: Record<StoryKind, string> = {
  best: 'Best Day 2 rate',
  worst: 'Worst Day 2 rate',
  winRate: 'Best win rate',
  tech: 'Tech that converted'
};
const STORY_UNIT: Record<StoryKind, string> = { best: '', worst: '', winRate: ' games', tech: ' lists' };
/** Where each bar ends: Day 2 rates sit well under 40%, win rates around 50%. */
const BAR_MAX: Record<StoryKind, number> = { best: 40, worst: 40, winRate: 100, tech: 40 };

/** A link when there is somewhere to go, otherwise the same box as a plain element. */
function MaybeLink(props: { href: string | undefined; class: string; children: JSX.Element }) {
  return (
    <Show when={props.href} fallback={<div class={props.class}>{props.children}</div>}>
      {href => (
        <A class={props.class} href={href()}>
          {props.children}
        </A>
      )}
    </Show>
  );
}

/**
 * The headline event: its name, the champion beside the rest of the Top 8 in
 * one band, and up to three stories under it.
 */
export function EventBand(props: {
  tournamentKey: string;
  onlineArchetypes: ArchetypeIndexEntry[] | undefined;
  /** The page is on the online scope, so online archetype pages are valid links. */
  onlineScope: boolean;
}) {
  const key = () => props.tournamentKey;
  const [meta] = createResource(key, fetchMeta);
  const [players] = createResource(key, fetchParticipants);
  const [fieldIndex] = createResource(key, fetchArchetypes);
  const [conversion] = createResource(key, fetchConversionIndex);

  const playerList = () => resolved(players) ?? [];
  const lookup = createMemo(() =>
    buildLookup(props.onlineArchetypes ?? [], resolved(fieldIndex) ?? [], key(), props.onlineScope)
  );
  const topEight = createMemo(() =>
    playerList()
      .filter(p => typeof p.placement === 'number' && p.placement >= 1 && p.placement <= 8)
      .sort((a, b) => (a.placement ?? 0) - (b.placement ?? 0))
  );
  const winner = () => topEight().find(p => p.placement === 1);
  const day2 = () => playerList().filter(p => p.madePhase2).length;
  const stories = createMemo(() =>
    buildEventStories(playerList(), resolved(conversion) ?? null, winner()?.deckName ?? null)
  );

  const eventMeta = () => resolved(meta) as { name?: string; playerCount?: number } | undefined;
  const playerCount = () => eventMeta()?.playerCount ?? playerList().length;
  const date = () => {
    const parts = shortDateParts(tournamentDate(key()));
    return parts ? `${parts.month} ${parts.day}` : null;
  };
  const metaLine = () =>
    [
      date(),
      playerCount() > 0 ? `${playerCount().toLocaleString()} players` : null,
      day2() > 0 ? `${day2().toLocaleString()} to Day 2` : null
    ]
      .filter(Boolean)
      .join(' · ');

  return (
    <section class='home-event'>
      <header class='home-event-head'>
        <h2 class='home-event-title'>{eventMeta()?.name ?? prettyTournamentName(key())}</h2>
        <p class='home-event-meta'>{metaLine()}</p>
      </header>
      {/* Gate on loading, not on a winner: players.json can be absent or lack a
          first place, and that must not leave an eternal skeleton. */}
      <Show when={!players.loading} fallback={<Skeleton height='300px' />}>
        <Show when={winner()}>
          {w => <Band winner={w()} rest={topEight().filter(p => p !== w())} lookup={lookup()} />}
        </Show>
        <Show when={stories().length > 0}>
          <div class='home-stories'>
            <For each={stories()}>{s => <StoryRow story={s} lookup={lookup()} eventKey={key()} />}</For>
          </div>
        </Show>
      </Show>
    </section>
  );
}

function Band(props: { winner: TournamentParticipant; rest: TournamentParticipant[]; lookup: Lookup }) {
  const deck = () => props.winner.deckName ?? '';
  const deckRef = () => props.lookup(props.winner.deckName);
  const entry = () => deckRef().entry;
  const record = () => formatRecord(props.winner);
  return (
    <div class='home-band'>
      <div class='home-champ'>
        <div class='home-champ-art'>
          <CardStack thumbnails={entry()?.thumbnails ?? []} size='sm' sizes='180px' />
        </div>
        <div class='home-champ-body'>
          <span class='home-label'>Winner</span>
          <MaybeLink class='home-champ-name' href={profileHref(props.winner)}>
            {props.winner.name}
          </MaybeLink>
          <Show when={record() !== '—'}>
            <span class='home-champ-record'>{record()}</span>
          </Show>
          <Show when={deck()}>
            <MaybeLink class='home-champ-deck' href={deckRef().href}>
              <ArchetypeIcons slugs={deckIcons(deck(), entry())} size={18} />
              {deck()}
              <Show when={props.winner.country}>
                <span class='home-country'>{props.winner.country}</span>
              </Show>
            </MaybeLink>
          </Show>
        </div>
      </div>
      <Show when={props.rest.length > 0}>
        <div class='home-cut'>
          <h3 class='home-cut-title'>Top 8</h3>
          <ol class='home-cut-list'>
            <For each={props.rest}>{p => <CutRow player={p} lookup={props.lookup} />}</For>
          </ol>
        </div>
      </Show>
    </div>
  );
}

function CutRow(props: { player: TournamentParticipant; lookup: Lookup }) {
  const deck = () => props.player.deckName ?? '';
  const deckRef = () => props.lookup(props.player.deckName);
  const entry = () => deckRef().entry;
  return (
    <li class='home-cut-row'>
      <span class='home-place'>{props.player.placement}</span>
      <MaybeLink class='home-player' href={profileHref(props.player)}>
        {props.player.name}
      </MaybeLink>
      <MaybeLink class='home-deck' href={deckRef().href}>
        <ArchetypeIcons slugs={deckIcons(deck(), entry())} size={18} reserveSlot />
        <span>{deck() || '—'}</span>
      </MaybeLink>
    </li>
  );
}

function StoryRow(props: { story: EventStory; lookup: Lookup; eventKey: string }) {
  const s = () => props.story;
  const deckRef = () => (s().card ? undefined : props.lookup(s().subject));
  const entry = () => deckRef()?.entry;
  const art = () => (s().card ? [`${s().card!.set}/${s().card!.number}`] : (entry()?.thumbnails ?? []).slice(0, 1));
  const href = () => {
    const { card } = s();
    // The card is the event's, so its page opens on the event's scope.
    if (card) {
      return `/cards/${card.set}/${card.number}?scope=${encodeURIComponent(scopeParam(props.eventKey) ?? '')}`;
    }
    return deckRef()?.href;
  };
  return (
    <MaybeLink class='home-story' href={href()}>
      <div class='home-story-art'>
        <CardStack thumbnails={art()} size='sm' sizes='96px' />
      </div>
      <div class='home-story-body'>
        <span class='home-label'>{STORY_LABEL[s().kind]}</span>
        <span class='home-story-subject'>{s().subject}</span>
        <span class='home-story-line'>
          {s().made.toLocaleString()} of {s().of.toLocaleString()}
          {STORY_UNIT[s().kind]} · field {whole(s().field)}
        </span>
        <Bar value={s().value} field={s().field} max={BAR_MAX[s().kind]} />
      </div>
      <span class='home-story-value'>{whole(s().value)}</span>
    </MaybeLink>
  );
}

/** The story's rate as a bar, with a tick where the field sits. */
function Bar(props: { value: number; field: number; max: number }) {
  const pos = (n: number) => `${Math.min(100, (n / props.max) * 100)}%`;
  return (
    <span class='home-bar' aria-hidden='true'>
      <span class='home-bar-fill' style={{ width: pos(props.value) }} />
      <span class='home-bar-tick' style={{ left: pos(props.field) }} />
    </span>
  );
}
