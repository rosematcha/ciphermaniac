/**
 * The house on the server: which event Draft is on, and bringing it up to the
 * live pipeline.
 *
 * Settlement is lazy. Pages Functions have no cron, so whenever a request
 * reads an event (the season state, a pick, a season or the leaderboard), it
 * first takes one house step if the live index has moved since the last one
 * (see shared/draft/sync), then settles the picks that step decided. A quiet
 * event costs one small R2 read and one D1 read per request; a step reads only
 * the round files it needs. Steps race safely (see ./db).
 * @module functions/lib/draft/house
 */

import {
  type CardPick,
  deckMarket,
  HOUSE_STAKE,
  type HousePick,
  type ListOutcomes,
  type Market,
  type Pick as MarketPick,
  outcomeOf,
  pickPaid,
  settleCard,
  settleHouse,
  settlePick
} from '../../../shared/draft/book.js';
import type { EventState } from '../../../shared/draft/event.js';
import {
  draftCardsKey,
  draftListsKey,
  draftPlayersKey,
  readCardBook,
  readLists,
  readPlayers
} from '../../../shared/draft/files.js';
import { advance, type LiveView, recordsWanted, roundsWanted } from '../../../shared/draft/sync.js';
import { isRecord } from '../../../shared/data/validate.js';
import { LIVE_SCHEDULE_KEY } from '../../../shared/live/schedule.js';
import type { LiveEvent, LiveIndex, LiveRound } from '../../../shared/live/types.js';
import type { D1Like } from '../types.js';
import {
  createEvent,
  duePicks,
  type PickRow,
  readEvent,
  type Settled,
  settlePicks,
  type Stored,
  writeStep
} from './db.js';

export interface DraftBucket {
  get: (key: string) => Promise<{ text: () => Promise<string> } | null>;
}

export interface DraftEnv {
  LIVE_DB?: D1Like;
  REPORTS?: DraftBucket;
  /** The accounts database, for who is signed in and the leaderboard's names. */
  TOURNAMENT_DB?: D1Like;
}

export interface Ready {
  db: D1Like;
  bucket: DraftBucket;
}

const HOUR = 3_600_000;
/** Settled at most this many picks a request, so a busy event can't run a request out of time; the rest go next. */
const SETTLE_BATCH = 500;

export async function readJson(bucket: DraftBucket, key: string): Promise<unknown> {
  const object = await bucket.get(key);
  if (!object) {
    return null;
  }
  try {
    return JSON.parse(await object.text()) as unknown;
  } catch {
    return null;
  }
}

/** The Play! Pokémon season an event belongs to: RK9 titles, and so slugs, carry its year. */
export function seasonOf(slug: string): string {
  return /-(\d{4})$/.exec(slug)?.[1] ?? '';
}

const dayStart = (day: string) => Date.parse(`${day}T00:00:00Z`);

/** Picks open on the venue's first morning: the first listed day at the widest offset ahead of UTC. */
export const opensAt = (event: Pick<LiveEvent, 'firstDay'>): number => dayStart(event.firstDay) - 14 * HOUR;

/** The event Draft is on: the soonest on the schedule whose days aren't over where it's held. */
export async function scheduledEvent(bucket: DraftBucket, now: number): Promise<LiveEvent | null> {
  const schedule = await readJson(bucket, LIVE_SCHEDULE_KEY);
  const events = isRecord(schedule) && Array.isArray(schedule.events) ? (schedule.events as LiveEvent[]) : [];
  const ahead = events.filter(event => now < dayStart(event.lastDay) + 36 * HOUR);
  return ahead.sort((a, b) => a.firstDay.localeCompare(b.firstDay))[0] ?? null;
}

function initialState(event: LiveEvent): EventState {
  return {
    slug: event.slug,
    name: event.name,
    kind: event.kind,
    rk9Id: event.rk9Id,
    firstDay: event.firstDay,
    round: 0,
    complete: false,
    postedAt: 0,
    field: 0,
    finished: false,
    listed: false
  };
}

/** The event with its markets, brought up to date; null while its picks aren't open or it has no card book. */
export async function followEvent(ready: Ready, event: LiveEvent, now: number): Promise<Stored | null> {
  const stored = await readEvent(ready.db, event.slug);
  if (stored) {
    return step(ready, stored, now);
  }
  if (now < opensAt(event)) {
    return null;
  }
  const book = readCardBook(await readJson(ready.bucket, draftCardsKey(event.slug)));
  if (!book) {
    return null;
  }
  await createEvent(ready.db, seasonOf(event.slug), initialState(event), [deckMarket(book)]);
  const created = await readEvent(ready.db, event.slug);
  return created && step(ready, created, now);
}

async function readRounds(bucket: DraftBucket, slug: string, wanted: number[]): Promise<Map<number, LiveRound>> {
  const read = await Promise.all(wanted.map(round => readJson(bucket, `live/v1/${slug}/r${round}.json`)));
  return new Map(
    read.flatMap((round, i) =>
      isRecord(round) && Array.isArray(round.matches) ? [[wanted[i], round as unknown as LiveRound]] : []
    )
  );
}

async function readIndex(bucket: DraftBucket, slug: string): Promise<LiveIndex | null> {
  const raw = await readJson(bucket, `live/v1/${slug}/index.json`);
  return isRecord(raw) && typeof raw.round === 'number' ? (raw as unknown as LiveIndex) : null;
}

/** What a step needs from R2: the round files, the records and the lists, each only when it does. */
async function readLive(bucket: DraftBucket, stored: Stored, index: LiveIndex | null): Promise<LiveView> {
  const { state } = stored.row;
  const [rounds, players, lists] = await Promise.all([
    readRounds(bucket, state.slug, roundsWanted(state, stored.markets, index)),
    recordsWanted(state, stored.markets, index) ? readJson(bucket, draftPlayersKey(state.slug)) : null,
    index?.finished && !state.listed ? readJson(bucket, draftListsKey(state.rk9Id)) : null
  ]);
  return { index, rounds, records: readPlayers(players), lists: readLists(lists) };
}

/** The markets a step changed, each with the version it read, so a pick that landed meanwhile isn't undone. */
function changedMarkets(before: readonly Market[], after: readonly Market[]) {
  const was = new Map(before.map(m => [m.id, m]));
  return after
    .filter(m => JSON.stringify(m) !== JSON.stringify(was.get(m.id)))
    .map(m => ({ ...m, seen: was.get(m.id)?.version ?? m.version }));
}

/** One house step, if the live index has moved or the lists are due; then the picks it decided are paid. */
export async function step(ready: Ready, stored: Stored, now: number): Promise<Stored> {
  const { row, markets } = stored;
  const { slug } = row.state;
  const index = await readIndex(ready.bucket, slug);
  if ((index?.hash ?? '') === row.hash && !(row.state.finished && !row.state.listed)) {
    return stored;
  }
  const live = await readLive(ready.bucket, stored, index);
  const next = advance(row.state, markets, live, now);
  // Whether this step or a racing one landed, the stored event is now the newer one.
  await writeStep(ready.db, slug, row, {
    state: next.event,
    hash: index?.hash ?? '',
    markets: changedMarkets(markets, next.markets)
  });
  const current = (await readEvent(ready.db, slug)) ?? stored;
  await settleDue(ready, current, live.lists);
  return current;
}

function settleRow(row: PickRow, lists: ListOutcomes | null): Settled[] {
  if (row.kind === 'market') {
    const next = settlePick(
      JSON.parse(row.body) as MarketPick,
      row.market ? (JSON.parse(row.market) as Market) : undefined
    );
    return next.result ? [[row.id, next.result, pickPaid(next), next]] : [];
  }
  if (!lists) {
    return [];
  }
  if (row.kind === 'card') {
    const pick = JSON.parse(row.body) as CardPick;
    const next = settleCard(pick, outcomeOf(lists, pick.card, pick.tier));
    return [[row.id, next.result ?? 'lost', next.paid ?? 0, next]];
  }
  const taken = JSON.parse(row.body) as HousePick;
  const house = settleHouse(taken, outcomeOf(lists, taken.card, 'cut'));
  return [[row.id, house.result ?? 'lost', house.result === 'won' ? HOUSE_STAKE : 0, house]];
}

/** Pays every open pick on the event that its markets or the lists have decided. */
async function settleDue(ready: Ready, stored: Stored, lists: ListOutcomes | null): Promise<void> {
  const { listed, rk9Id, slug } = stored.row.state;
  const rows = await duePicks(ready.db, slug, listed, SETTLE_BATCH);
  const needLists = listed && !lists && rows.some(r => r.kind !== 'market');
  const known = needLists ? readLists(await readJson(ready.bucket, draftListsKey(rk9Id))) : lists;
  await settlePicks(
    ready.db,
    rows.flatMap(r => settleRow(r, known))
  );
}
