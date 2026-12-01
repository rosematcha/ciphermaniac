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
  type HousePick,
  type Market,
  type Pick,
  START_BALANCE,
  type Wallet
} from '../../../shared/draft/book.js';
import type { EventState } from '../../../shared/draft/event.js';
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

/** An event and its markets, in the order they opened; null before Draft follows it. */
export async function readEvent(db: D1Like, slug: string): Promise<Stored | null> {
  const [events, markets] = await db.batch([
    db.prepare('SELECT season, state, hash, sync FROM draft_events WHERE slug = ?').bind(slug),
    db.prepare('SELECT body FROM draft_markets WHERE slug = ? ORDER BY rowid').bind(slug)
  ]);
  const row = (events.results?.[0] ?? null) as { season: string; state: string; hash: string; sync: string } | null;
  if (!row) {
    return null;
  }
  return {
    row: { ...row, state: parse<EventState>(row.state) },
    // `seen` is the version a step read, kept only to guard its write.
    markets: ((markets.results ?? []) as { body: string }[]).map(m => {
      const { seen: _, ...market } = parse<Market & { seen?: number }>(m.body);
      return market;
    })
  };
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
      .bind(state.slug, season, JSON.stringify(state), token),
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
  next: { state: EventState; hash: string; markets: (Market & { seen?: number })[] }
): Promise<void> {
  const token = newToken();
  const markets = JSON.stringify(next.markets);
  await db.batch([
    db
      .prepare(
        'UPDATE draft_events SET state = ?1, hash = ?2, sync = ?3 WHERE slug = ?4 AND sync = ?5 AND NOT EXISTS (' +
          "SELECT 1 FROM draft_markets m JOIN json_each(?6) j ON m.slug = ?4 AND m.id = json_extract(j.value, '$.id') " +
          "WHERE m.version != json_extract(j.value, '$.seen'))"
      )
      .bind(JSON.stringify(next.state), next.hash, token, slug, before.sync, markets),
    insertMarkets(db, slug, next.markets, token)
  ]);
}

// ---------------------------------------------------------------- wallets and picks

export interface PickRow {
  id: number;
  kind: 'market' | 'card' | 'house';
  body: string;
  stake: number;
  market: string | null;
}

/** Open picks on this event that may be due: on markets no longer open, or every card and house pick once `listed`. */
export async function duePicks(db: D1Like, slug: string, listed: boolean, limit: number): Promise<PickRow[]> {
  const { results } = await db
    .prepare(
      'SELECT p.id, p.kind, p.body, p.stake, m.body AS market FROM draft_picks p ' +
        'LEFT JOIN draft_markets m ON m.slug = p.slug AND m.id = p.market ' +
        "WHERE p.slug = ? AND p.result IS NULL AND ((p.kind = 'market' AND m.status != 'open') OR (? AND p.kind != 'market')) " +
        'LIMIT ?'
    )
    .bind(slug, listed ? 1 : 0, limit)
    .all<PickRow>();
  return results;
}

/** One settled pick: its row, result, what it paid back, and its body with the result in. */
export type Settled = [id: number, result: string, paid: number, body: Pick | CardPick | HousePick];

/** Stamps each still-open pick with this settlement and pays every wallet exactly what it stamped. */
export async function settlePicks(db: D1Like, settled: readonly Settled[]): Promise<void> {
  if (settled.length === 0) {
    return;
  }
  const token = newToken();
  const mine = 'p.token = ?1 AND p.account = draft_wallets.account AND p.season = draft_wallets.season';
  await db.batch([
    db
      .prepare(
        "UPDATE draft_picks SET result = json_extract(s.value, '$[1]'), paid = json_extract(s.value, '$[2]'), " +
          "body = json_extract(s.value, '$[3]'), token = ?1 FROM json_each(?2) AS s " +
          "WHERE draft_picks.id = json_extract(s.value, '$[0]') AND draft_picks.result IS NULL"
      )
      .bind(token, JSON.stringify(settled)),
    db
      .prepare(
        `UPDATE draft_wallets SET balance = balance + (SELECT COALESCE(SUM(paid), 0) FROM draft_picks p WHERE ${mine}), ` +
          `riding = riding - (SELECT COALESCE(SUM(stake), 0) FROM draft_picks p WHERE ${mine}) ` +
          'WHERE (season, account) IN (SELECT season, account FROM draft_picks WHERE token = ?1)'
      )
      .bind(token)
  ]);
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
        'UPDATE draft_wallets SET balance = balance - ?3, riding = riding + ?3, token = ?4 WHERE season = ?1 AND account = ?2 ' +
          'AND EXISTS (SELECT 1 FROM draft_markets WHERE slug = ?5 AND id = ?6 AND token = ?4)'
      )
      .bind(at.season, at.account, pick.charge, token, at.slug, next.id),
    db
      .prepare(
        "INSERT INTO draft_picks (season, account, slug, kind, market, body, stake, at) SELECT ?1, ?2, ?3, 'market', ?4, ?5, ?6, ?7 " +
          'WHERE EXISTS (SELECT 1 FROM draft_wallets WHERE season = ?1 AND account = ?2 AND token = ?8) RETURNING id'
      )
      .bind(at.season, at.account, at.slug, next.id, JSON.stringify(pick), pick.charge, pick.at, token)
  ]);
  return inserted(results);
}

/** Records a card pick, or nothing if the event changed, the wallet is short or the safe limit is spent. */
export async function placeCardPick(db: D1Like, at: Placing, pick: Omit<CardPick, 'id'>): Promise<number | null> {
  const token = newToken();
  const room =
    "(?7 = 0 OR ?3 + (SELECT COALESCE(SUM(stake), 0) FROM draft_picks WHERE account = ?2 AND slug = ?4 AND kind = 'card' " +
    `AND safe = 1 AND result IS NULL) <= ${SAFE_STAKE})`;
  const results = await db.batch([
    ensureWallet(db, at.season, at.account),
    db
      .prepare(
        'UPDATE draft_wallets SET balance = balance - ?3, riding = riding + ?3, token = ?6 ' +
          `WHERE season = ?1 AND account = ?2 AND balance >= ?3 AND ${eventIs} AND ${room}`
      )
      .bind(at.season, at.account, pick.stake, at.slug, at.seen, token, pick.safe ? 1 : 0),
    db
      .prepare(
        "INSERT INTO draft_picks (season, account, slug, kind, market, body, stake, safe, at) SELECT ?1, ?2, ?3, 'card', ?4, ?5, ?6, ?7, ?8 " +
          'WHERE EXISTS (SELECT 1 FROM draft_wallets WHERE season = ?1 AND account = ?2 AND token = ?9) RETURNING id'
      )
      .bind(
        at.season,
        at.account,
        at.slug,
        pick.card,
        JSON.stringify(pick),
        pick.stake,
        pick.safe ? 1 : 0,
        pick.at,
        token
      )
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

/** The account's season: its wallet and every pick, oldest first; a fresh wallet if it has none yet. */
export async function readWallet(db: D1Like, season: string, account: string): Promise<Wallet> {
  const [wallets, picks] = await db.batch([
    db.prepare('SELECT balance FROM draft_wallets WHERE season = ? AND account = ?').bind(season, account),
    db
      .prepare('SELECT id, kind, body FROM draft_picks WHERE account = ? AND season = ? ORDER BY id')
      .bind(account, season)
  ]);
  const balance = (wallets.results?.[0] as { balance: number } | undefined)?.balance ?? START_BALANCE;
  const wallet: Wallet = { season, balance, picks: [], cardPicks: [], house: [] };
  for (const row of (picks.results ?? []) as { id: number; kind: string; body: string }[]) {
    if (row.kind === 'market') {
      wallet.picks.push({ ...parse<Pick>(row.body), id: row.id });
    } else if (row.kind === 'card') {
      wallet.cardPicks.push({ ...parse<CardPick>(row.body), id: row.id });
    } else {
      wallet.house.push(parse<HousePick>(row.body));
    }
  }
  return wallet;
}

/** Events with this account's open picks in the season, so reading the season settles them. */
export async function openEvents(db: D1Like, season: string, account: string): Promise<string[]> {
  const { results } = await db
    .prepare('SELECT DISTINCT slug FROM draft_picks WHERE account = ? AND season = ? AND result IS NULL')
    .bind(account, season)
    .all<{ slug: string }>();
  return results.map(row => row.slug);
}

export interface Ranked {
  account: string;
  points: number;
}

/** The season's top `limit` by balance plus riding, and the account's own place. */
export async function readLeaders(
  db: D1Like,
  season: string,
  limit: number,
  account: string | null
): Promise<{ top: Ranked[]; mine: (Ranked & { rank: number }) | null; players: number }> {
  const [top, mine, count] = await db.batch([
    db
      .prepare(
        'SELECT account, balance + riding AS points FROM draft_wallets WHERE season = ? ORDER BY points DESC, account LIMIT ?'
      )
      .bind(season, limit),
    db
      .prepare(
        'SELECT account, balance + riding AS points, 1 + (SELECT COUNT(*) FROM draft_wallets w WHERE w.season = m.season ' +
          'AND w.balance + w.riding > m.balance + m.riding) AS rank FROM draft_wallets m WHERE season = ? AND account = ?'
      )
      .bind(season, account ?? ''),
    db.prepare('SELECT COUNT(*) AS players FROM draft_wallets WHERE season = ?').bind(season)
  ]);
  return {
    top: (top.results ?? []) as Ranked[],
    mine: ((mine.results ?? [])[0] ?? null) as (Ranked & { rank: number }) | null,
    players: ((count.results ?? [])[0] as { players: number } | undefined)?.players ?? 0
  };
}
