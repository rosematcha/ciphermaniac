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
import type { D1Like, D1Statement } from '../types.js';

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

/** Markets opened since a step read the row (`state`, against the step's `?1`), in the order they opened. */
const LATE =
  "SELECT 1000000 + o.key AS k, 'text' AS t, o.value AS v FROM json_each(state, '$.open') o WHERE o.value NOT IN (" +
  "SELECT CASE n.type WHEN 'object' THEN json_extract(n.value, '$.id') ELSE n.value END FROM json_each(?1, '$.markets') n)";

/** The step's list at `path` with the late openings after it: its markets, or its open IDs. */
const withLate = (path: string) =>
  `json((SELECT json_group_array(CASE t WHEN 'object' THEN json(v) ELSE v END) FROM (` +
  `SELECT key AS k, type AS t, value AS v FROM json_each(?1, '${path}') UNION ALL ${LATE} ORDER BY k)))`;

/**
 * Lands a house step whole, or not at all: only if no other step landed since
 * `before` was read and every market it changes still stands at the version it
 * read (`seen`). A pick that moved one meanwhile keeps its move, and the next
 * request takes the step again from there. A market opened meanwhile is kept
 * after the step's, for the next step to move on.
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
        `UPDATE draft_events SET state = json_set(?1, '$.markets', ${withLate('$.markets')}, '$.open', ${withLate('$.open')}), ` +
          'hash = ?2, sync = ?3 WHERE slug = ?4 AND sync = ?5 AND NOT EXISTS (' +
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

/** Runs a pick's write, whose last statement returns its row, and reads the wallet it leaves in the same trip. */
async function landed(db: D1Like, { season, account }: Placing, write: D1Statement[]): Promise<string | null> {
  const results = await db.batch([...write, ...walletStatements(db, season, account)]);
  return results[write.length - 1].results?.length ? walletText(season, results.slice(write.length)) : null;
}

/** Which of the account's open picks on the event a change is to: its kind and key, and its outcome or count in the body. */
export interface Outcome {
  kind: 'market' | 'deck' | 'card';
  /** The row's `market`: a market pick's market, `tier:deck`, or a card's set and number. */
  key: string;
  /** Where the body keeps the outcome (`$.outcome`, `$.tier`, `$.exact.copies`), and its value. */
  path: string;
  value: string | number | null;
  /** Open picks on it from before this time (ms) stay apart: a market's from before the house last priced it. */
  since: number;
}

/** A pick placed, merged into the open one on its outcome, changed or cancelled (shared/draft/book `Restake`). */
export interface Change {
  outcome: Outcome;
  /** The open pick it replaces: its row and the stake that row holds. Null for a new pick. */
  open: { id: number; stake: number } | null;
  /** The pick after it; null cancels the open one. */
  pick: { body: object; stake: number; safe?: boolean; at: number } | null;
  /** Points it takes from the wallet; negative for what it gives back. */
  delta: number;
  /**
   * A market pick: the market after it, the version the change was quoted at,
   * and the market as it opened, when this pick opens it (shared/draft/sync
   * `fieldMarket`).
   */
  market?: { next: Market; quoted: number; opened?: Market };
}

/**
 * Binds the parameters a statement uses from the list every statement in a
 * change shares, up to the highest it numbers, since D1 takes no more.
 */
function prepared(db: D1Like, sql: string, params: unknown[]) {
  const last = Math.max(...[...sql.matchAll(/\?(\d+)/g)].map(m => Number(m[1])));
  return db.prepare(sql).bind(...params.slice(0, last));
}

/** The account's open picks on the change's outcome. */
const onOutcome =
  'account = ?2 AND result IS NULL AND slug = ?4 AND kind = ?12 AND market = ?13 AND json_extract(body, ?14) IS ?15';

/**
 * The open pick a change replaces is still open, on its outcome, at the stake
 * it read; with none, no other change opened one since `since`.
 */
const stillOpen =
  `(EXISTS (SELECT 1 FROM draft_picks WHERE id = ?10 AND stake = ?11 AND ${onOutcome}) OR ` +
  `(?10 IS NULL AND NOT EXISTS (SELECT 1 FROM draft_picks WHERE season = ?1 AND at >= ?23 AND ${onOutcome})))`;

/** The wallet covers the change, and no other change moved its picks on the outcome since it read them. */
const covered = `EXISTS (SELECT 1 FROM draft_wallets WHERE season = ?1 AND account = ?2 AND balance >= ?3) AND ${stillOpen}`;

const walletMoved = 'EXISTS (SELECT 1 FROM draft_wallets WHERE season = ?1 AND account = ?2 AND token = ?6)';

const ROW = {
  insert:
    'INSERT INTO draft_picks (season, account, slug, kind, market, body, stake, safe, at) ' +
    `SELECT ?1, ?2, ?4, ?12, ?13, ?16, ?17, ?18, ?19 WHERE ${walletMoved} RETURNING id`,
  update: `UPDATE draft_picks SET body = ?16, stake = ?17, safe = ?18, at = ?19 WHERE id = ?10 AND ${walletMoved} RETURNING id`,
  remove: `DELETE FROM draft_picks WHERE id = ?10 AND ${walletMoved} RETURNING id`
};

const pickParams = (pick: Change['pick']) =>
  pick ? [JSON.stringify(pick.body), pick.stake, pick.safe ? 1 : 0, pick.at] : [null, null, 0, null];

const marketParams = (market: Change['market']) =>
  market ? [JSON.stringify(market.next), market.next.id, market.quoted] : [null, null, null];

/**
 * The most markets opened with no pick on the server (../../api/draft/open)
 * an event holds, settled or not, before it refuses another: room left under
 * house `MOST_MARKETS` for picks to open theirs.
 */
export const MOST_OPENED = 1000;

/**
 * With `?25`, room for one more market opened with no pick: fewer than `?25`
 * held. Without, a pick opens it, only if the pick itself lands (`covered`).
 */
const roomFor =
  `(CASE WHEN ?25 IS NULL THEN (${covered}) ` +
  "ELSE (SELECT count(*) FROM draft_markets WHERE slug = ?4 AND json_extract(body, '$.unpicked')) < ?25 END)";

/**
 * A player's market as it opens: its row, which a pick then moves from
 * there, and its place in the event's row, which a read finds markets by.
 * The row carries the event's token the change read, never the change's own,
 * so a pick's wallet moves only if its own move of the market lands. Opening
 * leaves the event's `sync` alone, so picks racing it still land; a step that
 * read the row before keeps the market (`writeStep`).
 */
const OPENING = {
  row: `INSERT OR IGNORE INTO draft_markets (slug, id, body, version, status, token) SELECT ?4, ?21, ?24, 0, 'open', ?5 WHERE ${eventIs} AND ${roomFor}`,
  kept:
    "UPDATE draft_events SET state = json_insert(state, '$.markets[#]', ?21, '$.open[#]', ?21) " +
    "WHERE slug = ?4 AND sync = ?5 AND json_type(state, '$.open') = 'array' " +
    'AND EXISTS (SELECT 1 FROM draft_markets WHERE slug = ?4 AND id = ?21) ' +
    "AND NOT EXISTS (SELECT 1 FROM json_each(state, '$.open') WHERE value = ?21)",
  // A row written before events kept their markets gets both lists here, so a step that read it before keeps the opening too.
  listed:
    "UPDATE draft_events SET state = json_set(state, '$.markets', json((SELECT json_group_array(CASE status WHEN 'open' THEN id " +
    "ELSE json(json_remove(body, '$.seen')) END) FROM (SELECT id, status, body FROM draft_markets WHERE slug = ?4 ORDER BY rowid))), " +
    "'$.open', json((SELECT json_group_array(id) FROM (SELECT id FROM draft_markets WHERE slug = ?4 AND status = 'open' ORDER BY rowid)))) " +
    "WHERE slug = ?4 AND sync = ?5 AND json_type(state, '$.open') IS NULL"
};

/**
 * Opens a player's market with no pick on it, for a local pick to quote from;
 * nothing if the event moved since `seen`, or already holds `MOST_OPENED` such markets.
 */
export async function openMarket(db: D1Like, slug: string, seen: string, market: Market): Promise<void> {
  const params: unknown[] = Array.from({ length: 25 }, () => null);
  params.splice(3, 3, slug, seen, newToken());
  params[20] = market.id;
  params[23] = JSON.stringify({ ...market, unpicked: true });
  params[24] = MOST_OPENED;
  await db.batch([OPENING.row, OPENING.kept, OPENING.listed].map(sql => prepared(db, sql, params)));
}

/** The statement that writes the pick's row: a new one, the open one changed, or the open one cancelled. */
const rowOf = ({ pick, open }: Change) => (pick ? (open ? ROW.update : ROW.insert) : ROW.remove);

/**
 * The statements that move the wallet: with a market, the market first, at
 * the version quoted, and while nobody has picked it, at the time it was
 * priced, so an opening that raced this one isn't priced over.
 */
function movesOf(market: boolean): string[] {
  const wallet = `UPDATE draft_wallets SET balance = balance - ?3, riding = riding + ?8, token = ?6, ${onWeekend(7, '?9')} WHERE season = ?1 AND account = ?2`;
  return market
    ? [
        "UPDATE draft_markets SET body = ?20, version = version + 1, token = ?6 WHERE slug = ?4 AND id = ?21 AND version = ?22 AND status = 'open' " +
          "AND (version > 0 OR json_extract(body, '$.pricedAt') IS json_extract(?20, '$.pricedAt')) " +
          `AND ${eventIs} AND ${covered}`,
        `${wallet} AND EXISTS (SELECT 1 FROM draft_markets WHERE slug = ?4 AND id = ?21 AND token = ?6)`
      ]
    : [`${wallet} AND balance >= ?3 AND ${eventIs} AND ${stillOpen}`];
}

/**
 * Lands a change to the account's picks on one outcome, or nothing if the
 * event, the market (at the version quoted), the open pick, or the wallet
 * changed under it, or the wallet is short. The wallet's riding moves by the
 * stake's change, and what a cancelled market pick sold back below its cost
 * counts in the weekend's net. Answers the wallet as it leaves it (`walletJson`), or null.
 */
export async function changePick(db: D1Like, at: Placing, change: Change): Promise<string | null> {
  const { outcome, open, pick, delta, market } = change;
  const rides = (pick?.stake ?? 0) - (open?.stake ?? 0);
  const placing = [at.season, at.account, delta, at.slug, at.seen, newToken(), at.weekend, rides, rides - delta];
  const replacing = open ? [open.id, open.stake] : [null, null];
  const opened = market?.opened;
  const params = [
    ...placing,
    ...replacing,
    ...[outcome.kind, outcome.key, outcome.path, outcome.value],
    ...pickParams(pick),
    ...marketParams(market),
    outcome.since,
    opened ? JSON.stringify(opened) : null,
    null
  ];
  const statements = [
    opened && OPENING.row,
    ...movesOf(Boolean(market)),
    opened && OPENING.kept,
    opened && OPENING.listed,
    rowOf(change)
  ];
  return landed(db, at, [
    ensureWallet(db, at.season, at.account),
    ...statements.flatMap(sql => (sql ? [prepared(db, sql, params)] : []))
  ]);
}

/** Takes the house offer once an event, while the wallet is nearly out; null if it isn't. */
export async function claimHouse(db: D1Like, at: Placing, house: HousePick, threshold: number): Promise<string | null> {
  return landed(db, at, [
    ensureWallet(db, at.season, at.account),
    db
      .prepare(
        "INSERT OR IGNORE INTO draft_picks (season, account, slug, kind, market, body, stake, at) SELECT ?1, ?2, ?4, 'house', 'house', ?6, 0, ?7 " +
          `FROM draft_wallets WHERE season = ?1 AND account = ?2 AND balance + riding <= ?3 AND ${eventIs} RETURNING id`
      )
      .bind(at.season, at.account, threshold, at.slug, at.seen, JSON.stringify(house), Date.now())
  ]);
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

const balanceOf = (db: D1Like, season: string, account: string) =>
  db.prepare('SELECT balance FROM draft_wallets WHERE season = ? AND account = ?').bind(season, account);

/** The balance, a fresh wallet's if the account has none yet, and what `picks` selects. */
const balanceAnd = async <T>(db: D1Like, season: string, account: string, picks: D1Statement) =>
  balanceIn<T>(await db.batch([balanceOf(db, season, account), picks]));

function balanceIn<T>([wallets, rows]: { results?: unknown[] }[]) {
  const balance = (wallets.results?.[0] as { balance: number } | undefined)?.balance ?? START_BALANCE;
  return { balance, rows: (rows.results ?? []) as T[] };
}

/** The account's season: its wallet and every pick, oldest first. */
export async function readWallet(db: D1Like, season: string, account: string): Promise<Wallet> {
  const picks = db
    .prepare('SELECT id, kind, body FROM draft_picks WHERE account = ? AND season = ? ORDER BY id')
    .bind(account, season);
  const { balance, rows } = await balanceAnd<{ id: number; kind: string; body: string }>(db, season, account, picks);
  return walletOf(season, balance, rows);
}

/**
 * What a pick is checked against: the balance, and the account's open picks on one market, deck or card.
 * The `+` keeps the planner off the account's index, which would walk the whole season.
 */
export async function readHolding(db: D1Like, at: Placing, kind: Outcome['kind'], key: string): Promise<Wallet> {
  const picks = db
    .prepare(
      'SELECT id, kind, body FROM draft_picks WHERE slug = ? AND market = ? AND result IS NULL ' +
        'AND +account = ? AND +season = ? AND kind = ? ORDER BY id'
    )
    .bind(at.slug, key, at.account, at.season, kind);
  const { balance, rows } = await balanceAnd<{ id: number; kind: string; body: string }>(
    db,
    at.season,
    at.account,
    picks
  );
  return walletOf(at.season, balance, rows);
}

/**
 * `readWallet` as JSON text, put together by the database: parsing and rewriting a long season's picks
 * here takes more than the CPU time a request gets. Each row holds the picks
 * of at most 1,000 IDs, since D1 refuses a string over 2 MB.
 */
export async function walletJson(db: D1Like, season: string, account: string): Promise<string> {
  return walletText(season, await db.batch(walletStatements(db, season, account)));
}

const walletStatements = (db: D1Like, season: string, account: string) => [
  balanceOf(db, season, account),
  db
    .prepare(
      "SELECT kind, group_concat(CASE kind WHEN 'house' THEN body ELSE json_set(body, '$.id', id) END, ',' ORDER BY id) " +
        'AS picks FROM draft_picks WHERE account = ? AND season = ? GROUP BY kind, id / 1000 ORDER BY id / 1000'
    )
    .bind(account, season)
];

function walletText(season: string, results: { results?: unknown[] }[]): string {
  const { balance, rows } = balanceIn<{ kind: string; picks: string }>(results);
  const lists = Object.entries({ picks: 'market', deckPicks: 'deck', cardPicks: 'card', house: 'house' }).map(
    ([name, kind]) =>
      `"${name}":[${rows
        .filter(row => row.kind === kind)
        .map(row => row.picks)
        .join()}]`
  );
  return `{"season":${JSON.stringify(season)},"balance":${balance},${lists.join(',')}}`;
}

/** An event's name as a board heading: every event on its weekend's board, or its own. */
export interface EventName {
  slug: string;
  name: string;
}

/**
 * The account's picks in the season, open and settled, oldest first, and the
 * names of their events, newest first. The wallet's balance is left at zero.
 */
export async function readPicks(
  db: D1Like,
  season: string,
  account: string
): Promise<{ wallet: Wallet; events: EventName[] }> {
  const { results } = await db
    .prepare('SELECT id, slug, kind, body FROM draft_picks WHERE account = ? AND season = ? ORDER BY id')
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
