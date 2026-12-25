/**
 * The house on the server: which event Draft is on, and bringing it up to the
 * live pipeline.
 *
 * Settlement is lazy. Pages Functions have no cron, so whenever a request
 * reads an event (the season state, a pick, a season or the leaderboard), it
 * first takes one house step if the live index has moved since the last one
 * (see shared/draft/sync), then settles the picks that step decided. A step
 * that decides picks marks the event `settling`, which stays until every pick
 * it decided is paid, a batch a request, so a failed or capped payout carries
 * on with the next read. A quiet event costs one small R2 read and one D1 read
 * per request; a step reads only the round files it needs. Steps race safely
 * (see ./db).
 *
 * Events whose round 1 falls on the same weekend are one board
 * (shared/draft/board): each is followed and stepped on its own, and the first
 * carries the board's deck and card picks, settled from every event's lists
 * once all are in.
 * @module functions/lib/draft/house
 */

import {
  type CardPick,
  type DeckPick,
  hitKeys,
  HOUSE_STAKE,
  houseListed,
  type HousePick,
  type ListOutcomes,
  type Market,
  type Pick as MarketPick,
  NO_LISTS,
  pickPaid,
  settleDeck,
  settleListed,
  settlePick
} from '../../../shared/draft/book.js';
import { boardBook, nextBoard } from '../../../shared/draft/board.js';
import { CARD_TIERS, type CardBook } from '../../../shared/draft/cards.js';
import type { EventState, ListTier } from '../../../shared/draft/event.js';
import {
  draftCardsKey,
  draftFeaturedKey,
  draftListsKey,
  draftPlayersKey,
  readCardBook,
  readFeatured,
  readLists,
  readPlayers
} from '../../../shared/draft/files.js';
import {
  advance,
  fieldMarket,
  listsFinal,
  listsNews,
  listsWanted,
  type LiveView,
  recordsWanted,
  roundsWanted
} from '../../../shared/draft/sync.js';
import { isRecord } from '../../../shared/data/validate.js';
import { opensAt, weekendOf } from '../../../shared/live/draftDay.js';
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
  unsettledEvents,
  writeStep
} from './db.js';

export interface DraftBucket {
  get: (key: string) => Promise<{ etag?: string; text: () => Promise<string> } | null>;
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

/** Earlier events a leaderboard read settles beside its board's, so lists that came late reach the ranks. */
const CATCH_UP = 3;
/** Settled at most this many picks a request, so a busy event can't run a request out of time; the rest go next. */
const SETTLE_BATCH = 500;

/** A bucket file's JSON; null for none, or one that isn't JSON. */
async function parsed(object: { text: () => Promise<string> } | null): Promise<unknown> {
  try {
    return object && (JSON.parse(await object.text()) as unknown);
  } catch {
    return null;
  }
}

export const readJson = async (bucket: DraftBucket, key: string): Promise<unknown> => parsed(await bucket.get(key));

/** The Play! Pokémon season an event belongs to: RK9 titles, and so slugs, carry its year. */
export function seasonOf(slug: string): string {
  return /-(\d{4})$/.exec(slug)?.[1] ?? '';
}

/**
 * The board Draft is on: the soonest event on the schedule whose days aren't
 * over where it's held, with every other whose round 1 is on the same weekend,
 * by first day and then slug. Empty with nothing scheduled. An event over
 * before the rest of its weekend stays on, so the board keeps its first event,
 * which carries the shared picks, until the whole weekend is over.
 */
export async function scheduledBoard(bucket: DraftBucket, now: number): Promise<LiveEvent[]> {
  const schedule = await readJson(bucket, LIVE_SCHEDULE_KEY);
  const events = isRecord(schedule) && Array.isArray(schedule.events) ? (schedule.events as LiveEvent[]) : [];
  return nextBoard(events, now);
}

/** The board's card books as this isolate last read them, and their files' ETags. */
let held: { files: string; book: CardBook } | undefined;

/**
 * The card books of every event on a board, as one; null until each event has its own. Parsed again
 * only once a file changes, since a book is about 180 KB and every deck or card pick reads it. A
 * read that fails isn't kept.
 */
export async function readBoardBook(
  bucket: DraftBucket,
  board: readonly Pick<LiveEvent, 'slug' | 'kind'>[]
): Promise<CardBook | null> {
  const objects = await Promise.all(board.map(event => bucket.get(draftCardsKey(event.slug))));
  const files = objects.every(o => o?.etag) ? board.map(({ slug }, i) => `${slug}@${objects[i]?.etag}`).join() : '';
  if (files && held?.files === files) {
    return held.book;
  }
  const books = await Promise.all(objects.map(async object => readCardBook(await parsed(object))));
  const book = books.every(b => b !== null)
    ? boardBook(
        books,
        board.map(event => event.kind)
      )
    : null;
  if (book) {
    held = { files, book };
  }
  return book;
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
    listed: []
  };
}

/**
 * The most markets an event opens players' markets up to. An event's row
 * keeps every settled market whole, about 320 bytes each, so this holds it
 * well under D1's 1 MB row however many players are opened.
 */
export const MOST_MARKETS = 1500;

/** A player's market as their first pick opens it, from the field the poller priced; null for any other, or once an event holds `MOST_MARKETS`. */
export async function fieldOpening(ready: Ready, stored: Stored, id: string): Promise<Market | null> {
  const { state } = stored.row;
  if (stored.markets.length >= MOST_MARKETS) {
    return null;
  }
  const field = readFeatured(await readJson(ready.bucket, draftFeaturedKey(state.slug)));
  return field && fieldMarket(state, field, id);
}

/** Whether the poller has featured anyone from the event's roster, which opens its picks early. */
const rosterIn = async (bucket: DraftBucket, slug: string) =>
  (readFeatured(await readJson(bucket, draftFeaturedKey(slug)))?.players.length ?? 0) > 0;

/**
 * The event with its markets, brought up to date; null while its picks aren't
 * open (from the day before round 1, or once its roster features players) or, for a board's first event, until every event's card book is in.
 * `board` is the event's board, first event first; the first carries the
 * board's deck and card picks.
 */
async function followEvent(ready: Ready, event: LiveEvent, now: number, board: LiveEvent[]): Promise<Stored | null> {
  const stored = await readEvent(ready.db, event.slug);
  if (stored) {
    return step(ready, stored, now);
  }
  if (now < opensAt(event) && !(await rosterIn(ready.bucket, event.slug))) {
    return null;
  }
  const first = board[0].slug === event.slug;
  const book = first ? await readBoardBook(ready.bucket, board) : null;
  if (first && !book) {
    return null;
  }
  const partners = board.slice(1).map(({ slug, rk9Id, kind }) => ({ slug, rk9Id, kind }));
  const names = partners.length > 0 ? { board: board.map(e => e.name) } : {};
  const state = { ...initialState(event), ...names, ...(first && partners.length > 0 ? { with: partners } : {}) };
  await createEvent(ready.db, seasonOf(event.slug), state, []);
  const created = await readEvent(ready.db, event.slug);
  return created && step(ready, created, now);
}

/** Every event on the board, brought up to date, in the board's order, one at a time so their writes don't interleave. */
export async function followBoard(ready: Ready, board: LiveEvent[], now: number): Promise<(Stored | null)[]> {
  const stored: (Stored | null)[] = [];
  for (const event of board) {
    stored.push(await followEvent(ready, event, now, board));
  }
  return stored;
}

/**
 * A few of the events with picks still open, each brought up to date: one
 * read of their state and index each. Which few turns each minute, so events
 * whose lists never come can't hold up the rest.
 */
export async function stepInTurn(ready: Ready, pending: readonly string[], now: number): Promise<void> {
  const turn = Math.floor(now / 60_000) % Math.max(1, pending.length);
  for (const slug of [...pending.slice(turn), ...pending.slice(0, turn)].slice(0, CATCH_UP)) {
    const stored = await readEvent(ready.db, slug);
    if (stored) {
      await step(ready, stored, now);
    }
  }
}

/** The season's earlier events with picks still open, a few at a time (`stepInTurn`). */
export async function catchUp(ready: Ready, season: string, board: LiveEvent[], now: number): Promise<void> {
  const pending = await unsettledEvents(
    ready.db,
    season,
    board.map(event => event.slug)
  );
  await stepInTurn(ready, pending, now);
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

/**
 * Every board event's lists, the first event's first, once all are in; null
 * until then. Once they're final, any that never came count as empty.
 */
async function readBoardLists(bucket: DraftBucket, state: EventState, now: number): Promise<ListOutcomes[] | null> {
  const ids = [state.rk9Id, ...(state.with ?? []).map(w => w.rk9Id)];
  const lists = await Promise.all(ids.map(async id => readLists(await readJson(bucket, draftListsKey(id)))));
  return lists.every(l => l !== null) || now >= listsFinal(state) ? lists.map(l => l ?? NO_LISTS) : null;
}

/** What a step needs from R2: the round files, the records and the lists, each only when it does. */
async function readLive(bucket: DraftBucket, stored: Stored, index: LiveIndex | null, now: number): Promise<LiveView> {
  const { state } = stored.row;
  const [rounds, players, lists] = await Promise.all([
    readRounds(bucket, state.slug, roundsWanted(state, stored.markets, index)),
    recordsWanted(state, index) ? readJson(bucket, draftPlayersKey(state.slug)) : null,
    index?.finished && listsWanted(state) ? readBoardLists(bucket, state, now) : null
  ]);
  return { index, rounds, records: readPlayers(players), lists };
}

/** The markets a step changed, each with the version it read, so a pick that landed meanwhile isn't undone. */
function changedMarkets(before: readonly Market[], after: readonly Market[]) {
  const was = new Map(before.map(m => [m.id, m]));
  return after
    .filter(m => JSON.stringify(m) !== JSON.stringify(was.get(m.id)))
    .map(m => ({ ...m, seen: was.get(m.id)?.version ?? m.version }));
}

/**
 * What the live pipeline shows that the stored step hasn't seen: a new index,
 * or lists that now settle a finished
 * event's tier or a card pick. Null while nothing has moved, so a read
 * writes nothing.
 */
async function liveNews(
  bucket: DraftBucket,
  stored: Stored,
  index: LiveIndex | null,
  now: number
): Promise<LiveView | null> {
  const { state, hash } = stored.row;
  if ((index?.hash ?? '') !== hash) {
    return readLive(bucket, stored, index, now);
  }
  const lists = index && state.finished && listsWanted(state) ? await readBoardLists(bucket, state, now) : null;
  return lists && listsNews(state, lists, now) ? { index, rounds: new Map(), records: null, lists } : null;
}

/** Lands one house step; one that decides picks marks the event settling until they're paid. */
async function land(ready: Ready, stored: Stored, live: LiveView, now: number): Promise<Stored> {
  const { row, markets } = stored;
  const next = advance(row.state, markets, live, now);
  const changed = changedMarkets(markets, next.markets);
  const listed = next.event.listed.length !== row.state.listed.length;
  const hits = (next.event.hits ?? 0) > (row.state.hits ?? 0);
  const decided = listed || hits || changed.some(m => m.status !== 'open');
  await writeStep(ready.db, row.state.slug, row, {
    state: decided ? { ...next.event, settling: true } : next.event,
    hash: live.index?.hash ?? '',
    markets: changed,
    all: next.markets
  });
  // Whether this step or a racing one landed, the stored event is now the newer one.
  return (await readEvent(ready.db, row.state.slug)) ?? stored;
}

/** One house step, if the live index has moved or the lists are due; then any picks still due are paid. */
export async function step(ready: Ready, stored: Stored, now: number): Promise<Stored> {
  const index = await readIndex(ready.bucket, stored.row.state.slug);
  const live = await liveNews(ready.bucket, stored, index, now);
  const current = live ? await land(ready, stored, live, now) : stored;
  if (current.row.state.settling) {
    await settleDue(ready, current, live?.lists ?? null, now);
  }
  return current;
}

function settleRow(row: PickRow, lists: ListOutcomes[] | null, listed: readonly ListTier[]): Settled[] {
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
  if (row.kind === 'deck' || row.kind === 'card') {
    const pick = JSON.parse(row.body) as DeckPick | CardPick;
    const next =
      'deck' in pick
        ? settleDeck(pick, lists, listed.includes(pick.tier))
        : settleListed(pick, lists, listed.includes(pick.tier));
    return next.result ? [[row.id, next.result, next.paid ?? 0, next]] : [];
  }
  const house = houseListed(JSON.parse(row.body) as HousePick, lists, listed.includes('cut'));
  return house.result ? [[row.id, house.result, house.result === 'won' ? HOUSE_STAKE : 0, house]] : [];
}

/** The keys of picks the lists decide before their tier is listed (book `hitKeys`), reading the lists if a step found any. */
async function hitsDue(ready: Ready, state: EventState, lists: ListOutcomes[] | null, now: number) {
  const known = !lists && (state.hits ?? 0) > 0 ? await readBoardLists(ready.bucket, state, now) : lists;
  const waiting = CARD_TIERS.filter(t => !state.listed.includes(t));
  return { known, keys: known && state.hits ? hitKeys(known, waiting) : [] };
}

/** Pays a batch of the open picks on the event that its markets or the lists have decided; once none are left, it's settled. */
async function settleDue(ready: Ready, stored: Stored, lists: ListOutcomes[] | null, now: number): Promise<void> {
  const { state, sync } = stored.row;
  const hits = await hitsDue(ready, state, lists, now);
  const rows = await duePicks(ready.db, state.slug, { listed: state.listed, keys: hits.keys }, SETTLE_BATCH);
  const needLists = !hits.known && rows.some(r => r.kind !== 'market');
  const known = needLists ? await readBoardLists(ready.bucket, state, now) : hits.known;
  const settled = rows.flatMap(r => settleRow(r, known, state.listed));
  const drained = rows.length < SETTLE_BATCH && settled.length === rows.length;
  await settlePicks(ready.db, weekendOf(state), settled, drained ? { slug: state.slug, sync } : null);
}
