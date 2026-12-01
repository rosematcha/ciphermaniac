/**
 * Draft's tables in `LIVE_DB` (config/d1/migrations/live-0004-draft.sql).
 *
 * Every write that depends on what was read is one batch whose statements are
 * each conditional on the batch's first change, named by a random token: a
 * house step only lands if the event's `sync` is still the one it read, a
 * pick only if its market is at the quoted version and the event unchanged,
 * and a settlement only credits the picks it stamped. D1 runs a batch as one
 * transaction, so two requests racing for the same change can't both make it.
 * Lists of rows go in as one JSON array through `json_each`, which keeps every
 * request to a handful of statements.
 * @module functions/lib/draft/db
 */

import {
  type CardPick,
  type DeckPick,
  type HousePick,
  type Market,
  type Pick,
  START_BALANCE,
  type Wallet
} from '../../../shared/draft/book.js';
import type { EventState, ListTier } from '../../../shared/draft/event.js';
import { boardOf, weekendOf } from '../../../shared/live/draftDay.js';
import { SAFE_STAKE } from '../../../shared/draft/cards.js';
import type { D1Like } from '../types.js';

export interface EventRow {
  season: string;
  state: EventState;
  hash: string;
  sync: string;
}

export interface Stored {
  row: EventRow;
  markets: Market[];
}

export const newToken = (): string => crypto.randomUUID();

const parse = <T>(text: string): T => JSON.parse(text) as T;

/**
 * Kept in the event's row with its state: its markets in the order they
 * opened, an open one by ID and a settled one whole, since a settled market
 * never changes again, and the open IDs again on their own. A read then
 * fetches only the open markets' rows, and walks only their IDs to find them.
 */
type Kept = (string | Market)[];

/** The event's state with its markets kept beside it, as the row stores it. */
function stateRow(state: EventState, markets: readonly Market[]): string {
  const open = markets.filter(m => m.status === 'open').map(m => m.id);
  return JSON.stringify({ ...state, markets: markets.map(m => (m.status === 'open' ? m.id : m)), open });
}

/** A market's body as stored; `seen` is the version a step read, kept only to guard its write. */
function marketOf(body: string): Market {
  const { seen: _, ...market } = parse<Market & { seen?: number }>(body);
  return market;
}

/** An event and its markets, in the order they opened; null before Draft follows it. */
export async function readEvent(db: D1Like, slug: string): Promise<Stored | null> {
  const [events, open] = await db.batch([
    db.prepare('SELECT season, state, hash, sync FROM draft_events WHERE slug = ?').bind(slug),
    db
      .prepare(
        "SELECT m.id, m.body FROM json_each((SELECT state FROM draft_events WHERE slug = ?1), '$.open') j " +
          'CROSS JOIN draft_markets m ON m.slug = ?1 AND m.id = j.value'
      )
      .bind(slug)
  ]);
  const row = (events.results?.[0] ?? null) as { season: string; state: string; hash: string; sync: string } | null;
  if (!row) {
    return null;
  }
  const { markets: kept, open: _, ...state } = parse<EventState & { markets?: Kept; open?: string[] }>(row.state);
  const bodies = new Map(((open.results ?? []) as { id: string; body: string }[]).map(m => [m.id, marketOf(m.body)]));
  return {
    row: { ...row, state },
    markets: kept
      ? kept.flatMap(k => (typeof k === 'string' ? (bodies.get(k) ?? []) : [k]))
      : await everyMarket(db, slug)
  };
}

/** Every market of an event written before its row kept them, by reading each one. */
async function everyMarket(db: D1Like, slug: string): Promise<Market[]> {
  const { results } = await db
    .prepare('SELECT body FROM draft_markets WHERE slug = ? ORDER BY rowid')
    .bind(slug)
    .all<{ body: string }>();
  return results.map(m => marketOf(m.body));
}

/**
 * Starts following an event with its first markets. Its markets go in only
 * with the row this request created, so a second request doing the same
 * changes nothing, even after a pick has moved them.
 */
export async function createEvent(db: D1Like, season: string, state: EventState, markets: Market[]): Promise<void> {
  const token = newToken();
  await db.batch([
    db
      .prepare('INSERT OR IGNORE INTO draft_events (slug, season, state, sync) VALUES (?, ?, ?, ?)')
      .bind(state.slug, season, stateRow(state, markets), token),
    insertMarkets(db, state.slug, markets, token)
  ]);
}

/** New markets and changed ones, written only by the change that `token` names. */
function insertMarkets(db: D1Like, slug: string, markets: (Market & { seen?: number })[], token: string) {
  return db
    .prepare(
      'INSERT INTO draft_markets (slug, id, body, version, status, token) ' +
        "SELECT ?1, json_extract(value, '$.id'), value, json_extract(value, '$.version'), " +
        "json_extract(value, '$.status'), ?2 FROM json_each(?3) " +
        'WHERE (SELECT sync FROM draft_events WHERE slug = ?1) = ?2 ' +
        'ON CONFLICT (slug, id) DO UPDATE SET body = excluded.body, version = excluded.version, ' +
        'status = excluded.status, token = excluded.token'
    )
    .bind(slug, token, JSON.stringify(markets));
}

/**
 * Lands a house step whole, or not at all: only if no other step landed since
 * `before` was read and every market it changes still stands at the version it
 * read (`seen`). A pick that moved one meanwhile keeps its move, and the next
 * request takes the step again from there.
 */
export async function writeStep(
  db: D1Like,
  slug: string,
  before: EventRow,
  next: { state: EventState; hash: string; markets: (Market & { seen?: number })[]; all: readonly Market[] }
): Promise<void> {
  const token = newToken();
  const markets = JSON.stringify(next.markets);
  await db.batch([
    db
      .prepare(
        'UPDATE draft_events SET state = ?1, hash = ?2, sync = ?3 WHERE slug = ?4 AND sync = ?5 AND NOT EXISTS (' +
          "SELECT 1 FROM json_each(?6) j CROSS JOIN draft_markets m ON m.slug = ?4 AND m.id = json_extract(j.value, '$.id') " +
          "WHERE m.version != json_extract(j.value, '$.seen'))"
      )
      .bind(stateRow(next.state, next.all), next.hash, token, slug, before.sync, markets),
    insertMarkets(db, slug, next.markets, token)
  ]);
}

// ---------------------------------------------------------------- wallets and picks

export interface PickRow {
  id: number;
  kind: 'market' | 'deck' | 'card' | 'house';
  body: string;
  stake: number;
  market: string | null;
}

/**
 * Open picks on this event that may be due: on markets no longer open, deck
 * and card picks in a `listed` tier (the house offer with `cut`), and those `keys`
 * names (book `settleKey`, and `house:` with its card).
 */
export async function duePicks(
  db: D1Like,
  slug: string,
  due: { listed: readonly ListTier[]; keys: readonly string[] },
  limit: number
): Promise<PickRow[]> {
  const { results } = await db
    .prepare(
      'SELECT p.id, p.kind, p.body, p.stake, m.body AS market FROM draft_picks p ' +
        'LEFT JOIN draft_markets m ON m.slug = p.slug AND m.id = p.market ' +
        "WHERE p.slug = ? AND p.result IS NULL AND ((p.kind = 'market' AND m.status != 'open') OR " +
        "(CASE p.kind WHEN 'house' THEN 'cut' ELSE json_extract(p.body, '$.tier') END) IN (SELECT value FROM json_each(?)) OR " +
        "(CASE p.kind WHEN 'house' THEN 'house:' || json_extract(p.body, '$.card') ELSE json_extract(p.body, '$.tier') || ':' || " +
        "json_extract(p.body, '$.card') || COALESCE('#' || json_extract(p.body, '$.exact.copies'), '') || " +
        "CASE WHEN json_array_length(p.body, '$.odds.decks') + json_array_length(p.body, '$.odds.finish') > 0 THEN '+' ELSE '' END END) " +
        'IN (SELECT value FROM json_each(?))) LIMIT ?'
    )
    .bind(slug, JSON.stringify(due.listed), JSON.stringify(due.keys), limit)
    .all<PickRow>();
  return results;
}

/** One settled pick: its row, result, what it paid back, and its body with the result in. */
export type Settled = [id: number, result: string, paid: number, body: Pick | DeckPick | CardPick | HousePick];

/**
 * A wallet's weekend net once a pick lands on `weekend` (bound as `?n`), with
 * `net` more: it starts over on a later weekend, and an earlier one's
 * settlement, its lists come late, leaves it alone.
 */
const onWeekend = (n: number, net = '0') =>
  `week = CASE WHEN weekend > ?${n} THEN week WHEN weekend = ?${n} THEN week + ${net} ELSE ${net} END, ` +
  `weekend = MAX(weekend, ?${n})`;

/**
 * Stamps each still-open pick with this settlement and pays every wallet
 * exactly what it stamped, adding the net to its `weekend`'s. With `done`, the
 * last batch of a step's picks, the event stops settling in the same change,
 * unless another step has landed.
 */
export async function settlePicks(
  db: D1Like,
  weekend: string,
  settled: readonly Settled[],
  done: { slug: string; sync: string } | null = null
): Promise<void> {
  const token = newToken();
  const pay = [
    db
      .prepare(
        "UPDATE draft_picks SET result = json_extract(s.value, '$[1]'), paid = json_extract(s.value, '$[2]'), " +
          "body = json_extract(s.value, '$[3]'), token = ?1 FROM json_each(?2) AS s " +
          "WHERE draft_picks.id = json_extract(s.value, '$[0]') AND draft_picks.result IS NULL"
      )
      .bind(token, JSON.stringify(settled)),
    db
      .prepare(
        `UPDATE draft_wallets SET balance = balance + s.paid, riding = riding - s.stake, ${onWeekend(2, 's.paid - s.stake')} ` +
          'FROM (SELECT season, account, SUM(paid) AS paid, SUM(stake) AS stake FROM draft_picks WHERE token = ?1 ' +
          'GROUP BY season, account) AS s WHERE draft_wallets.season = s.season AND draft_wallets.account = s.account'
      )
      .bind(token, weekend)
  ];
  const finish = done
    ? [
        db
          .prepare("UPDATE draft_events SET state = json_remove(state, '$.settling') WHERE slug = ? AND sync = ?")
          .bind(done.slug, done.sync)
      ]
    : [];
  const statements = [...(settled.length > 0 ? pay : []), ...finish];
  if (statements.length > 0) {
    await db.batch(statements);
  }
}

const ensureWallet = (db: D1Like, season: string, account: string) =>
  db
    .prepare('INSERT OR IGNORE INTO draft_wallets (season, account, balance) VALUES (?, ?, ?)')
    .bind(season, account, START_BALANCE);

const eventIs = 'EXISTS (SELECT 1 FROM draft_events WHERE slug = ?4 AND sync = ?5)';

export interface Placing {
  season: string;
  account: string;
  slug: string;
  /** The event's `sync` the pick was checked against. */
  seen: string;
  /** The event's weekend (shared/live/draftDay weekendOf). */
  weekend: string;
}

const inserted = (results: { results?: unknown[] }[]): number | null =>
  ((results.at(-1)?.results?.[0] ?? null) as { id: number } | null)?.id ?? null;

/** Records a market pick and moves its market, or nothing if the market, the event or the wallet changed. */
export async function placeMarketPick(
  db: D1Like,
  at: Placing,
  { pick, next, quoted }: { pick: Omit<Pick, 'id'>; next: Market; quoted: number }
): Promise<number | null> {
  const token = newToken();
  const results = await db.batch([
    ensureWallet(db, at.season, at.account),
    db
      .prepare(
        "UPDATE draft_markets SET body = ?6, version = version + 1, token = ?7 WHERE slug = ?4 AND id = ?8 AND version = ?9 AND status = 'open' " +
          `AND ${eventIs} AND EXISTS (SELECT 1 FROM draft_wallets WHERE season = ?1 AND account = ?2 AND balance >= ?3)`
      )
      .bind(at.season, at.account, pick.charge, at.slug, at.seen, JSON.stringify(next), token, next.id, quoted),
    db
      .prepare(
        `UPDATE draft_wallets SET balance = balance - ?3, riding = riding + ?3, token = ?4, ${onWeekend(7)} ` +
          'WHERE season = ?1 AND account = ?2 AND EXISTS (SELECT 1 FROM draft_markets WHERE slug = ?5 AND id = ?6 AND token = ?4)'
      )
      .bind(at.season, at.account, pick.charge, token, at.slug, next.id, at.weekend),
    db
      .prepare(
        "INSERT INTO draft_picks (season, account, slug, kind, market, body, stake, at) SELECT ?1, ?2, ?3, 'market', ?4, ?5, ?6, ?7 " +
          'WHERE EXISTS (SELECT 1 FROM draft_wallets WHERE season = ?1 AND account = ?2 AND token = ?8) RETURNING id'
      )
      .bind(at.season, at.account, at.slug, next.id, JSON.stringify(pick), pick.charge, pick.at, token)
  ]);
  return inserted(results);
}

/** A house-priced pick as its row keeps it: a deck pick by tier and deck, a card pick by card. */
export type Fixed = { kind: 'deck'; pick: Omit<DeckPick, 'id'> } | { kind: 'card'; pick: Omit<CardPick, 'id'> };

/** Records a deck or card pick, or nothing if the event changed, the wallet is short or the safe limit is spent. */
export async function placeFixedPick(db: D1Like, at: Placing, { kind, pick }: Fixed): Promise<number | null> {
  const token = newToken();
  const safe = kind === 'card' && pick.safe;
  const key = kind === 'card' ? pick.card : `${pick.tier}:${pick.deck}`;
  const room =
    "(?7 = 0 OR ?3 + (SELECT COALESCE(SUM(stake), 0) FROM draft_picks WHERE account = ?2 AND slug = ?4 AND kind = 'card' " +
    `AND safe = 1 AND result IS NULL) <= ${SAFE_STAKE})`;
  const results = await db.batch([
    ensureWallet(db, at.season, at.account),
    db
      .prepare(
        `UPDATE draft_wallets SET balance = balance - ?3, riding = riding + ?3, token = ?6, ${onWeekend(8)} ` +
          `WHERE season = ?1 AND account = ?2 AND balance >= ?3 AND ${eventIs} AND ${room}`
      )
      .bind(at.season, at.account, pick.stake, at.slug, at.seen, token, safe ? 1 : 0, at.weekend),
    db
      .prepare(
        'INSERT INTO draft_picks (season, account, slug, kind, market, body, stake, safe, at) SELECT ?1, ?2, ?3, ?10, ?4, ?5, ?6, ?7, ?8 ' +
          'WHERE EXISTS (SELECT 1 FROM draft_wallets WHERE season = ?1 AND account = ?2 AND token = ?9) RETURNING id'
      )
      .bind(at.season, at.account, at.slug, key, JSON.stringify(pick), pick.stake, safe ? 1 : 0, pick.at, token, kind)
  ]);
  return inserted(results);
}

/** Takes the house offer once an event, while the wallet is nearly out; null if it isn't. */
export async function claimHouse(db: D1Like, at: Placing, house: HousePick, threshold: number): Promise<number | null> {
  const results = await db.batch([
    ensureWallet(db, at.season, at.account),
    db
      .prepare(
        "INSERT OR IGNORE INTO draft_picks (season, account, slug, kind, market, body, stake, at) SELECT ?1, ?2, ?4, 'house', 'house', ?6, 0, ?7 " +
          `FROM draft_wallets WHERE season = ?1 AND account = ?2 AND balance + riding <= ?3 AND ${eventIs} RETURNING id`
      )
      .bind(at.season, at.account, threshold, at.slug, at.seen, JSON.stringify(house), Date.now())
  ]);
  return inserted(results);
}

/** Picks as the wallet holds them, by kind, in the order given. */
function walletOf(
  season: string,
  balance: number,
  rows: readonly { id: number; kind: string; body: string }[]
): Wallet {
  const wallet: Wallet = { season, balance, picks: [], deckPicks: [], cardPicks: [], house: [] };
  for (const row of rows) {
    if (row.kind === 'market') {
      wallet.picks.push({ ...parse<Pick>(row.body), id: row.id });
    } else if (row.kind === 'deck') {
      wallet.deckPicks.push({ ...parse<DeckPick>(row.body), id: row.id });
    } else if (row.kind === 'card') {
      wallet.cardPicks.push({ ...parse<CardPick>(row.body), id: row.id });
    } else {
      wallet.house.push(parse<HousePick>(row.body));
    }
  }
  return wallet;
}

/** The account's season: its wallet and every pick, oldest first; a fresh wallet if it has none yet. */
export async function readWallet(db: D1Like, season: string, account: string): Promise<Wallet> {
  const [wallets, picks] = await db.batch([
    db.prepare('SELECT balance FROM draft_wallets WHERE season = ? AND account = ?').bind(season, account),
    db
      .prepare('SELECT id, kind, body FROM draft_picks WHERE account = ? AND season = ? ORDER BY id')
      .bind(account, season)
  ]);
  const balance = (wallets.results?.[0] as { balance: number } | undefined)?.balance ?? START_BALANCE;
  return walletOf(season, balance, (picks.results ?? []) as { id: number; kind: string; body: string }[]);
}

/** An event's name as a board heading: every event on its weekend's board, or its own. */
export interface EventName {
  slug: string;
  name: string;
}

/**
 * The account's settled picks in the season, oldest first, and the names of
 * their events, newest first. Never an open pick: those stay private until
 * they settle. The wallet's balance is left at zero.
 */
export async function readSettled(
  db: D1Like,
  season: string,
  account: string
): Promise<{ wallet: Wallet; events: EventName[] }> {
  const { results } = await db
    .prepare(
      'SELECT id, slug, kind, body FROM draft_picks WHERE account = ? AND season = ? AND result IS NOT NULL ORDER BY id'
    )
    .bind(account, season)
    .all<{ id: number; slug: string; kind: string; body: string }>();
  const slugs = [...new Set(results.map(row => row.slug))];
  const named = slugs.length
    ? await db
        .prepare(
          "SELECT slug, state ->> '$.name' AS name, state -> '$.board' AS board FROM draft_events " +
            "WHERE slug IN (SELECT value FROM json_each(?)) ORDER BY state ->> '$.firstDay' DESC, slug"
        )
        .bind(JSON.stringify(slugs))
        .all<{ slug: string; name: string; board: string | null }>()
    : { results: [] };
  const events = named.results.map(row => ({
    slug: row.slug,
    name: row.board ? parse<string[]>(row.board).join(' and ') : row.name
  }));
  return { wallet: walletOf(season, 0, results), events };
}

/** Events with this account's open picks in the season, by slug, so reading the season settles them. */
export async function openEvents(db: D1Like, season: string, account: string): Promise<string[]> {
  const { results } = await db
    .prepare('SELECT DISTINCT slug FROM draft_picks WHERE account = ? AND season = ? AND result IS NULL ORDER BY slug')
    .bind(account, season)
    .all<{ slug: string }>();
  return results.map(row => row.slug);
}

/** The season's events, other than `skip`, with picks still open, by slug, so another read can settle them. */
export async function unsettledEvents(db: D1Like, season: string, skip: string[]): Promise<string[]> {
  const { results } = await db
    .prepare(
      'SELECT slug FROM draft_events e WHERE season = ? AND slug NOT IN (SELECT value FROM json_each(?)) ' +
        'AND EXISTS (SELECT 1 FROM draft_picks p WHERE p.slug = e.slug AND p.result IS NULL) ORDER BY slug'
    )
    .bind(season, JSON.stringify(skip))
    .all<{ slug: string }>();
  return results.map(row => row.slug);
}

/** The season's latest board Draft followed: its events' states without their markets, its first event first. */
export async function latestBoard(db: D1Like, season: string): Promise<EventState[]> {
  const { results } = await db
    .prepare(
      "SELECT json_remove(state, '$.markets', '$.open') AS state FROM draft_events WHERE season = ? " +
        "ORDER BY state ->> '$.firstDay' DESC, slug LIMIT 4"
    )
    .bind(season)
    .all<{ state: string }>();
  const states = results.map(row => parse<EventState>(row.state));
  return states.length > 0 ? boardOf(states, weekendOf(states[0])) : [];
}

export interface Ranked {
  account: string;
  points: number;
  /** Net on its settled picks on `weekend`; null with no pick there. */
  week: number | null;
}

/** Every ranked season by balance plus riding, with each one's net on `weekend` (`onWeekend`). */
export async function readLeaders(db: D1Like, season: string, weekend: string | null): Promise<Ranked[]> {
  const { results } = await db
    .prepare(
      'SELECT account, balance + riding AS points, CASE WHEN weekend = ?2 THEN week END AS week FROM draft_wallets ' +
        'WHERE season = ?1 ORDER BY balance + riding DESC'
    )
    .bind(season, weekend)
    .all<Ranked>();
  return results;
}

/** The account's points and place in the season: one more than the seasons on more points. Null before its first pick. */
export async function readPlace(
  db: D1Like,
  season: string,
  account: string
): Promise<{ points: number; rank: number } | null> {
  return db
    .prepare(
      'SELECT balance + riding AS points, 1 + (SELECT COUNT(*) FROM draft_wallets w WHERE w.season = m.season ' +
        'AND w.balance + w.riding > m.balance + m.riding) AS rank FROM draft_wallets m WHERE season = ? AND account = ?'
    )
    .bind(season, account)
    .first<{ points: number; rank: number }>();
}
