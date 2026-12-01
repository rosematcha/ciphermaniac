/**
 * Draft's endpoints as Pages runs them: Draft's tables in the live database's
 * schema, accounts and sessions in the events site's, and R2 as a map holding
 * the schedule, Stuttgart's recorded rounds, its players file and a card book.
 */

import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

import * as leaderboard from '../../functions/api/draft/leaderboard.ts';
import * as me from '../../functions/api/draft/me.ts';
import * as pick from '../../functions/api/draft/pick.ts';
import * as season from '../../functions/api/draft/season.ts';
import { createSession } from '../../functions/lib/auth/session.ts';
import { createEvent, duePicks, readEvent, settlePicks, writeStep } from '../../functions/lib/draft/db.ts';
import type { DraftEnv } from '../../functions/lib/draft/house.ts';
import { DECK_ID, deckMarket, type Market, START_BALANCE, type Wallet } from '../../shared/draft/book.ts';
import { draftCardsKey, draftPlayersKey } from '../../shared/draft/files.ts';
import { LIVE_SCHEDULE_KEY } from '../../shared/live/schedule.ts';
import { accountsDb, calls } from '../__utils__/accounts.ts';
import { BOOK_JSON, FIXTURE, indexAt, roundOf } from '../__utils__/draft/stuttgart.ts';
import { sqliteD1 } from '../__utils__/sqliteD1.ts';

const SLUG = 'stuttgart-2027';
const DAY = 86_400_000;
const today = (days = 0) => new Date(Date.now() + days * DAY).toISOString().slice(0, 10);

let env: DraftEnv;
let files: Map<string, string>;
let live: ReturnType<typeof sqliteD1>;
const call = calls(() => env as never);

function put(key: string, value: unknown) {
  files.set(key, JSON.stringify(value));
}

function schedule(firstDay = today(), lastDay = today(1)) {
  put(LIVE_SCHEDULE_KEY, {
    generatedAt: new Date().toISOString(),
    events: [
      {
        slug: SLUG,
        name: 'Stuttgart Regional Championships',
        kind: 'regional',
        rk9Id: FIXTURE.index.rk9Id,
        pod: 2,
        firstDay,
        lastDay
      }
    ]
  });
}

/** Round `n` as the poller has it `offset` from now: just paired, or complete. */
function postRound(n: number, complete: boolean, offset = -60_000) {
  const round = roundOf(n, complete);
  const at = new Date(Date.now() + offset).toISOString();
  put(`live/v1/${SLUG}/r${n}.json`, { ...round, updatedAt: at });
  put(`live/v1/${SLUG}/index.json`, { ...indexAt(n, complete), updatedAt: at });
}

beforeEach(() => {
  files = new Map();
  live = sqliteD1('live.sql');
  env = {
    LIVE_DB: live,
    TOURNAMENT_DB: accountsDb(),
    REPORTS: { get: key => Promise.resolve(files.has(key) ? { text: () => Promise.resolve(files.get(key)!) } : null) }
  };
  schedule();
  put(draftCardsKey(SLUG), BOOK_JSON);
  put(draftPlayersKey(SLUG), FIXTURE.players);
});

async function signIn(handle: string): Promise<string> {
  const db = env.TOURNAMENT_DB!;
  await db
    .prepare('INSERT INTO users (id, handle, created_at, age_checked_at) VALUES (?, ?, ?, ?)')
    .bind(`id-${handle}`, handle, Date.now(), Date.now())
    .run();
  return `cm_session=${await createSession(db, `id-${handle}`)}`;
}

interface Published {
  season: string;
  event: { slug: string; round: number } | null;
  upcoming: { slug: string } | null;
  markets: Market[];
}

const published = async () => (await (await call(season.onRequestGet, '/api/draft/season')).json()) as Published;
const mine = async (cookie: string) =>
  ((await (await call(me.onRequestGet, '/api/draft/me', { cookie })).json()) as { wallet: Wallet }).wallet;
const send = (cookie: string, body: Record<string, unknown>, origin?: string | null) =>
  call(pick.onRequestPost, '/api/draft/pick', { method: 'POST', cookie, body: { event: SLUG, ...body }, origin });

test('the season state opens the scheduled event with its deck market, from the card book', async () => {
  const state = await published();
  assert.equal(state.season, '2027');
  assert.equal(state.event?.slug, SLUG);
  assert.equal(state.upcoming, null);
  const deck = state.markets.find(m => m.id === DECK_ID);
  assert.deepEqual(deck?.names, [...BOOK_JSON.decks, 'Any other deck']);
});

test('an event days away is upcoming, with no markets; with nothing scheduled there is no event', async () => {
  schedule(today(3), today(4));
  const ahead = await published();
  assert.equal(ahead.event, null);
  assert.equal(ahead.upcoming?.slug, SLUG);
  assert.deepEqual(ahead.markets, []);
  put(LIVE_SCHEDULE_KEY, { generatedAt: new Date().toISOString(), events: [] });
  assert.deepEqual(await published(), { season: '', event: null, upcoming: null, markets: [] });
});

test('an event without a card book stays closed', async () => {
  files.delete(draftCardsKey(SLUG));
  const state = await published();
  assert.equal(state.event, null);
  assert.equal(state.upcoming?.slug, SLUG);
});

test('a pick needs a session from this site', async () => {
  await published();
  const order = { kind: 'market', market: DECK_ID, outcome: 0, stake: 100, version: 0 };
  assert.equal((await send('', order)).status, 401);
  const cookie = await signIn('pat');
  assert.equal((await send(cookie, order, 'https://evil.test')).status, 403);
});

test('a signed-in pick charges the wallet and moves the shared market; a stale version is refused', async () => {
  await published();
  const cookie = await signIn('pat');
  const placed = await send(cookie, { kind: 'market', market: DECK_ID, outcome: 0, stake: 100, version: 0 });
  assert.equal(placed.status, 200);
  const { wallet, market } = (await placed.json()) as { wallet: Wallet; market: Market };
  assert.equal(wallet.balance, START_BALANCE - wallet.picks[0].charge);
  assert.equal(market.version, 1);
  assert.equal((await published()).markets.find(m => m.id === DECK_ID)?.version, 1);

  const stale = await send(cookie, { kind: 'market', market: DECK_ID, outcome: 1, stake: 100, version: 0 });
  assert.equal(stale.status, 409);
  assert.equal(((await stale.json()) as { reason: string }).reason, 'moved');
  assert.equal((await mine(cookie)).picks.length, 1);
});

test('a card pick takes the stake at the posted odds, and safe picks share one limit an event', async () => {
  await published();
  const cookie = await signIn('pat');
  const boss = await send(cookie, { kind: 'card', card: 'MEG 114', stake: 80 });
  assert.equal(boss.status, 200);
  const { wallet } = (await boss.json()) as { wallet: Wallet };
  assert.equal(wallet.balance, START_BALANCE - 80);
  assert.equal(wallet.cardPicks[0].safe, true);
  const over = await send(cookie, { kind: 'card', card: 'MEG 114', stake: 30 });
  assert.equal(over.status, 409);
});

test('a whole stake only: a fractional market pick is refused', async () => {
  await published();
  const cookie = await signIn('pat');
  const order = { kind: 'market', market: DECK_ID, outcome: 0, version: 0 };
  const half = await send(cookie, { ...order, stake: 10.5 });
  assert.equal(half.status, 409);
  assert.equal(((await half.json()) as { reason: string }).reason, 'stake');
  assert.equal((await send(cookie, { ...order, stake: 10 })).status, 200);
});

test('the house offer is taken once, and only when nearly out', async () => {
  await published();
  const cookie = await signIn('pat');
  assert.equal((await send(cookie, { kind: 'house' })).status, 409);
  live.raw.prepare("INSERT INTO draft_wallets (season, account, balance) VALUES ('2027', 'id-pat', 150)").run();
  assert.equal((await send(cookie, { kind: 'house' })).status, 200);
  assert.equal((await send(cookie, { kind: 'house' })).status, 409);
  assert.deepEqual((await mine(cookie)).house, [{ slug: SLUG, card: 'MEG 114' }]);
});

test('reading the season settles a match pick from the live rounds and pays the wallet', async () => {
  await published();
  const cookie = await signIn('pat');
  postRound(1, false);
  const opened = await published();
  const table = opened.markets.find(m => m.id === 'match:1:301')!;
  const winner = FIXTURE.rounds[1].matches.find(m => m.table === 301)!.seats.findIndex(s => s.result === 'win');
  const placed = await send(cookie, { kind: 'market', market: table.id, outcome: winner, stake: 50, version: 0 });
  assert.equal(placed.status, 200);
  const before = await mine(cookie);

  // Its result posts well after the pick.
  postRound(1, true, 30 * 60_000);
  const after = await mine(cookie);
  const settled = after.picks.find(p => p.market === table.id)!;
  assert.equal(settled.result, 'won');
  assert.equal(after.balance, before.balance + settled.payout);
});

test('the leaderboard ranks signed-in seasons by balance plus riding, with the caller’s place', async () => {
  await published();
  await signIn('pat');
  const sam = await signIn('sam');
  await send(sam, { kind: 'card', card: 'MEG 114', stake: 50 });
  live.raw.prepare("INSERT INTO draft_wallets (season, account, balance) VALUES ('2027', 'id-pat', 1200)").run();
  const board = (await (await call(leaderboard.onRequestGet, '/api/draft/leaderboard', { cookie: sam })).json()) as {
    players: number;
    top: { handle: string; points: number; rank: number }[];
    mine: { handle: string; points: number; rank: number };
  };
  assert.equal(board.players, 2);
  assert.deepEqual(board.top, [
    { handle: 'pat', points: 1200, rank: 1 },
    { handle: 'sam', points: 1000, rank: 2 }
  ]);
  assert.deepEqual(board.mine, { handle: 'sam', points: 1000, rank: 2 });
  const anonymous = (await (await call(leaderboard.onRequestGet, '/api/draft/leaderboard')).json()) as { mine: null };
  assert.equal(anonymous.mine, null);
});

test('two settlements racing for the same picks pay them once', async () => {
  await published();
  const cookie = await signIn('pat');
  await send(cookie, { kind: 'market', market: DECK_ID, outcome: 0, stake: 100, version: 0 });
  live.raw
    .prepare("UPDATE draft_markets SET status = 'settled', body = json_set(body, '$.status', 'settled', '$.result', 0)")
    .run();
  assert.ok(await readEvent(live, SLUG));
  const due = await duePicks(live, SLUG, false, 10);
  assert.equal(due.length, 1);
  const body = JSON.parse(due[0].body) as { payout: number };
  const settled = [[due[0].id, 'won', body.payout, { ...body, result: 'won' }]] as never;
  await settlePicks(live, settled);
  await settlePicks(live, settled);
  const wallet = await mine(cookie);
  assert.equal(wallet.balance, START_BALANCE - wallet.picks[0].charge + body.payout);
});

test('a late second start of the event changes nothing, even after a pick has moved its market', async () => {
  await published();
  const cookie = await signIn('pat');
  await send(cookie, { kind: 'market', market: DECK_ID, outcome: 0, stake: 100, version: 0 });
  // A request that read no event before the pick lands its start after it.
  const { row } = (await readEvent(live, SLUG))!;
  await createEvent(live, row.season, row.state, [deckMarket(BOOK_JSON)]);
  const after = (await readEvent(live, SLUG))!;
  assert.equal(after.row.sync, row.sync);
  assert.equal(after.markets.find(m => m.id === DECK_ID)?.version, 1);
});

test('a house step that read a market a pick has moved since lands nothing, so the next one starts from the pick', async () => {
  await published();
  const cookie = await signIn('pat');
  const stored = (await readEvent(live, SLUG))!;
  const deck = stored.markets.find(m => m.id === DECK_ID)!;
  await send(cookie, { kind: 'market', market: DECK_ID, outcome: 0, stake: 100, version: 0 });
  const settled = { ...deck, status: 'settled' as const, result: 1, seen: deck.version };
  await writeStep(live, SLUG, stored.row, {
    state: { ...stored.row.state, round: 3 },
    hash: 'later',
    markets: [settled]
  });
  const after = (await readEvent(live, SLUG))!;
  assert.equal(after.row.sync, stored.row.sync);
  assert.equal(after.row.state.round, 0);
  assert.deepEqual(
    [after.markets.find(m => m.id === DECK_ID)?.status, after.markets.find(m => m.id === DECK_ID)?.version],
    ['open', 1]
  );
});
