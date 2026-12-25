/**
 * Draft's endpoints as Pages runs them: Draft's tables in the live database's
 * schema, accounts and sessions in the events site's, and R2 as a map holding
 * the schedule, Stuttgart's recorded rounds, its players file and a card book.
 */

import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

import * as leaderboard from '../../functions/api/draft/leaderboard.ts';
import * as me from '../../functions/api/draft/me.ts';
import * as openApi from '../../functions/api/draft/open.ts';
import * as pick from '../../functions/api/draft/pick.ts';
import * as picks from '../../functions/api/draft/picks.ts';
import * as season from '../../functions/api/draft/season.ts';
import { createSession } from '../../functions/lib/auth/session.ts';
import {
  changePick,
  createEvent,
  duePicks,
  MOST_OPENED,
  openMarket as openStored,
  readEvent,
  readHolding,
  readWallet,
  settlePicks,
  walletJson,
  writeStep
} from '../../functions/lib/draft/db.ts';
import { type DraftEnv, readBoardBook, step } from '../../functions/lib/draft/house.ts';
import { readyOf } from '../../functions/lib/draft/request.ts';
import {
  cardRevision,
  cardSizes,
  deckPays,
  type Market,
  MOVE_CAP,
  moveRoom,
  settleCard,
  START_BALANCE,
  type Wallet
} from '../../shared/draft/book.ts';
import { cardList, cardOdds } from '../../shared/draft/cards.ts';
import { draftCardsKey, draftFeaturedKey, draftListsKey, draftPlayersKey } from '../../shared/draft/files.ts';
import { prices } from '../../shared/draft/lmsr.ts';
import { fieldMarket, priceField, seatsOf } from '../../shared/draft/sync.ts';
import { weekendOf } from '../../shared/live/draftDay.ts';
import { LIVE_SCHEDULE_KEY } from '../../shared/live/schedule.ts';
import { accountsDb, calls } from '../__utils__/accounts.ts';
import { eventState } from '../__utils__/draft/state.ts';
import { BOOK_JSON, FIXTURE, indexAt, LISTS, LISTS_JSON, RECORDS, roundOf } from '../__utils__/draft/stuttgart.ts';
import { countingTrips, sqliteD1 } from '../__utils__/sqliteD1.ts';

const SLUG = 'stuttgart-2027';
/** São Paulo's book with a prediction for each finish: the decks' field shares, for every one. */
const TIERED = { ...BOOK_JSON, tiers: { day2: BOOK_JSON.shares, t128: BOOK_JSON.shares, cut: BOOK_JSON.shares } };
/** The field the poller priced from RK9's roster before round 1, at 0-0. */
const FIELD = { ...priceField(seatsOf(roundOf(1, false)), RECORDS), round: 0, at: 1 };
/** The cut market of the player with a record with the best chance of it, open before round 1 once someone opens it. */
const PLAYER = `cut:${FIELD.players.find(p => RECORDS.has(p.key))?.key}`;
const DAY = 86_400_000;
const today = (days = 0) => new Date(Date.now() + days * DAY).toISOString().slice(0, 10);

/** The latest Saturday no later than tomorrow: a regional's round 1 whose Friday, when its picks open, has begun everywhere. */
function openSaturday(): string {
  const tomorrow = Date.now() + DAY;
  return new Date(tomorrow - ((new Date(tomorrow).getUTCDay() + 1) % 7) * DAY).toISOString().slice(0, 10);
}

let env: DraftEnv;
let files: Map<string, string>;
let live: ReturnType<typeof sqliteD1>;
const call = calls(() => env as never);

function put(key: string, value: unknown) {
  files.set(key, JSON.stringify(value));
}

function schedule(firstDay = openSaturday(), lastDay = today(1)) {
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
  put(draftCardsKey(SLUG), TIERED);
  put(draftPlayersKey(SLUG), FIXTURE.players);
});

/** Runs `before` ahead of the next pick's write (a batch of more than a read's statements), as another request racing it; says whether it ran. */
function racing(before: () => Promise<unknown>): () => boolean {
  const db = Object.create(live) as typeof live;
  let ran = false;
  db.batch = async statements => {
    if (!ran && statements.length > 3) {
      ran = true;
      await before();
    }
    return live.batch(statements);
  };
  env = { ...env, LIVE_DB: db };
  return () => ran;
}

/** The rows the live database's batches answer from here on. */
function answered(): Record<string, unknown>[] {
  const rows: Record<string, unknown>[] = [];
  const db = Object.create(live) as typeof live;
  db.batch = async statements => {
    const results = await live.batch(statements);
    rows.push(...results.flatMap(r => (r.results ?? []) as Record<string, unknown>[]));
    return results;
  };
  env = { ...env, LIVE_DB: db };
  return rows;
}

/** Opens a player's market, as a local pick on them does first. */
const openMarket = (market: string, event = SLUG) =>
  call(openApi.onRequestPost, '/api/draft/open', { method: 'POST', body: { event, market } });

/** The season with RK9's roster priced, and `PLAYER`'s market opened before round 1. */
async function withPlayers(): Promise<Published> {
  put(draftFeaturedKey(SLUG), FIELD);
  await published();
  assert.equal((await openMarket(PLAYER)).status, 200);
  return published();
}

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
  event: { slug: string; round: number; settling?: boolean } | null;
  upcoming: { slug: string } | null;
  markets: Market[];
}

const published = async () => (await (await call(season.onRequestGet, '/api/draft/season')).json()) as Published;
const mine = async (cookie: string) =>
  ((await (await call(me.onRequestGet, '/api/draft/me', { cookie })).json()) as { wallet: Wallet }).wallet;
const send = (cookie: string, body: Record<string, unknown>, origin?: string | null) =>
  call(pick.onRequestPost, '/api/draft/pick', { method: 'POST', cookie, body: { event: SLUG, ...body }, origin });
/** What a card quote on the stored event is priced on now, with the card book's `revision`. */
const quotedOn = async (revision = '') => cardRevision(revision, (await readEvent(live, SLUG))!.row.state);

test('the season state opens the scheduled event, with no market until someone opens one', async () => {
  const state = await published();
  assert.equal(state.season, '2027');
  assert.equal(state.event?.slug, SLUG);
  assert.equal(state.upcoming, null);
  assert.deepEqual(state.markets, []);
});

test("a deck pick takes the stake on the card book's prediction, until round 1 pairs", async () => {
  await published();
  const cookie = await signIn('pat');
  const order = { kind: 'deck', deck: 'Slowking', tier: 'cut', stake: 100, revision: '' };
  assert.equal((await send(cookie, { ...order, revision: 'old' })).status, 409);
  assert.equal((await send(cookie, { ...order, tier: 'top8' })).status, 409);
  const placed = await send(cookie, order);
  assert.equal(placed.status, 200);
  const { wallet } = (await placed.json()) as { wallet: Wallet };
  assert.equal(wallet.balance, START_BALANCE - 100);
  const slowking = BOOK_JSON.shares[BOOK_JSON.decks.indexOf('Slowking')];
  assert.deepEqual([wallet.deckPicks[0].deck, wallet.deckPicks[0].predicted], ['Slowking', slowking]);
  postRound(1, false);
  await published();
  const closed = await send(cookie, order);
  assert.equal(((await closed.json()) as { reason: string }).reason, 'closed');
});

test("a player's first pick opens their market at the field's price, and a quote on another field is moved", async () => {
  await published();
  put(draftFeaturedKey(SLUG), FIELD);
  assert.equal((await published()).markets.length, 0, 'nobody has picked yet');
  const cookie = await signIn('pat');
  const order = { kind: 'market', market: PLAYER, outcome: 0, stake: 100, version: 0 };
  const older = await send(cookie, { ...order, priced: 0 });
  assert.equal(older.status, 409);
  const moved = (await older.json()) as { reason: string; market: Market };
  assert.deepEqual([moved.reason, moved.market.id, moved.market.pricedAt], ['moved', PLAYER, FIELD.at]);
  assert.equal((await send(cookie, { ...order, priced: FIELD.at })).status, 200);
  const opened = (await published()).markets.find(m => m.id === PLAYER);
  assert.equal(opened?.version, 1);
  assert.equal((await mine(cookie)).picks[0].market, PLAYER);
  // Anyone else picks it as it now stands.
  const lee = await signIn('lee');
  assert.equal((await send(lee, { ...order, version: 1 })).status, 200);
});

test('a market opens once, only for a player the field priced, and only from a field priced as the event stands', async () => {
  await published();
  put(draftFeaturedKey(SLUG), FIELD);
  const first = (await (await openMarket(PLAYER)).json()) as { market: Market };
  assert.deepEqual([first.market.id, first.market.version], [PLAYER, 0]);
  assert.equal((await openMarket(PLAYER)).status, 200);
  assert.equal((await published()).markets.filter(m => m.id === PLAYER).length, 1);
  assert.equal((await openMarket('cut:nobody here|US')).status, 409);
  assert.equal((await openMarket(`top8:${FIELD.players[1].key}`)).status, 409);
  // Round 1 pairs: the field priced before it no longer opens anyone.
  postRound(1, false);
  await published();
  assert.equal((await openMarket(`cut:${FIELD.players[1].key}`)).status, 409);
});

test('a market opens, or is quoted once open, only while picks on it are open', async () => {
  await published();
  put(draftFeaturedKey(SLUG), FIELD);
  assert.equal((await openMarket(PLAYER)).status, 200);
  postRound(1, false);
  put(draftFeaturedKey(SLUG), { ...FIELD, round: 1, complete: false });
  await published();
  assert.equal((await openMarket(PLAYER)).status, 409, 'held, and round 1 is paired');
  assert.equal((await openMarket(`cut:${FIELD.players[1].key}`)).status, 409, 'round 1 is paired');
});

test("an event row from before it kept its markets' IDs still lists every market once one opens", async () => {
  await published();
  put(draftFeaturedKey(SLUG), FIELD);
  assert.equal((await openMarket(PLAYER)).status, 200);
  await live.prepare("UPDATE draft_events SET state = json_remove(state, '$.markets', '$.open')").run();
  const other = `cut:${FIELD.players.find(p => `cut:${p.key}` !== PLAYER)!.key}`;
  assert.equal((await openMarket(other)).status, 200);
  assert.deepEqual(
    (await readEvent(live, SLUG))!.markets.map(m => m.id),
    [PLAYER, other]
  );
});

test('a house step read from an event row from before it kept its markets keeps a market opened since', async () => {
  await published();
  put(draftFeaturedKey(SLUG), FIELD);
  assert.equal((await openMarket(PLAYER)).status, 200);
  await live.prepare("UPDATE draft_events SET state = json_remove(state, '$.markets', '$.open')").run();
  const before = (await readEvent(live, SLUG))!;
  const other = `cut:${FIELD.players.find(p => `cut:${p.key}` !== PLAYER)!.key}`;
  assert.equal((await openMarket(other)).status, 200);
  postRound(1, false);
  await step(readyOf(env)!, before, Date.now());
  assert.ok((await readEvent(live, SLUG))!.markets.some(m => m.id === other));
});

test('a market a step closes as it opens is refused, not quoted', async () => {
  await published();
  put(draftFeaturedKey(SLUG), FIELD);
  const db = Object.create(live) as typeof live;
  db.batch = async statements => {
    const results = await live.batch(statements);
    if (statements.length === 3 && !files.has(`live/v1/${SLUG}/r1.json`)) {
      // Round 1 pairs, and a step lands, between the opening and the read after it.
      postRound(1, false);
      await step(readyOf({ ...env, LIVE_DB: live })!, (await readEvent(live, SLUG))!, Date.now());
    }
    return results;
  };
  env = { ...env, LIVE_DB: db };
  assert.equal((await openMarket(PLAYER)).status, 409);
});

/** Opens `count` markets nobody picks, as scripted openings would, beside the field's players; their IDs. */
async function openedUnpicked(count: number): Promise<string[]> {
  const { state, sync } = (await readEvent(live, SLUG))!.row;
  const opened = fieldMarket(state, FIELD, PLAYER)!;
  const ids = Array.from({ length: count }, (_, i) => `cut:player ${i}|US`);
  const [first, ...rest] = ids;
  const insert = live.raw.prepare(
    "INSERT INTO draft_markets (slug, id, body, version, status) VALUES (?, ?, ?, 0, 'open')"
  );
  for (const id of rest) {
    insert.run(SLUG, id, JSON.stringify({ ...opened, id, keys: [id.slice(4)], unpicked: true }));
  }
  // An event row without its lists has them rebuilt from the rows by the next opening.
  live.raw.exec("UPDATE draft_events SET state = json_remove(state, '$.markets', '$.open')");
  await openStored(live, SLUG, sync, { ...opened, id: first, keys: [first.slice(4)] });
  return ids;
}

test("markets opened with no pick count against the event's openings, repriced or settled, until a pick lands on one", async () => {
  await published();
  put(draftFeaturedKey(SLUG), FIELD);
  const [first] = await openedUnpicked(MOST_OPENED);
  // The house reprices and settles all but the first.
  await live
    .prepare(
      "UPDATE draft_markets SET version = 1, status = 'void', body = json_set(body, '$.version', 1, '$.status', 'void') WHERE id != ?"
    )
    .bind(first)
    .run();
  assert.equal((await openMarket(PLAYER)).status, 409);
  const cookie = await signIn('pat');
  const order = { kind: 'market', market: first, outcome: 0, stake: 100, version: 0, priced: FIELD.at };
  assert.equal((await send(cookie, order)).status, 200);
  assert.equal((await openMarket(PLAYER)).status, 200);
});

test("two openings racing for the event's last opening with no pick open one market", async () => {
  await published();
  put(draftFeaturedKey(SLUG), FIELD);
  await openedUnpicked(MOST_OPENED - 1);
  const other = `cut:${FIELD.players.find(p => `cut:${p.key}` !== PLAYER)!.key}`;
  const plain = env;
  const db = Object.create(live) as typeof live;
  let raced: Response | undefined;
  db.batch = async statements => {
    if (!raced && statements.length === 3) {
      // The other opening lands between this one's read and its insert.
      env = plain;
      raced = await openMarket(other);
    }
    return live.batch(statements);
  };
  env = { ...plain, LIVE_DB: db };
  const mine = await openMarket(PLAYER);
  assert.deepEqual([raced?.status, mine.status], [200, 409]);
});

test('a quote on a market nobody has picked names when it was priced, held or opened', async () => {
  await published();
  put(draftFeaturedKey(SLUG), FIELD);
  assert.equal((await openMarket(PLAYER)).status, 200);
  // A newer field, which a read from before the opening would quote the player from.
  put(draftFeaturedKey(SLUG), { ...FIELD, at: 2 });
  const cookie = await signIn('pat');
  const order = { kind: 'market', market: PLAYER, outcome: 0, stake: 100, version: 0 };
  const refused = await send(cookie, { ...order, priced: 2 });
  const moved = (await refused.json()) as { reason: string; market: Market };
  assert.deepEqual([moved.reason, moved.market.pricedAt], ['moved', FIELD.at]);
  assert.equal((await send(cookie, { ...order, priced: FIELD.at })).status, 200);
});

test("a first pick the wallet no longer covers lands nothing: it isn't charged, and opens no market", async () => {
  await published();
  put(draftFeaturedKey(SLUG), FIELD);
  const cookie = await signIn('pat');
  const deck = { kind: 'deck', deck: 'Slowking', tier: 'cut', stake: 100, revision: '' };
  assert.equal((await send(cookie, deck)).status, 200);
  // Another tab spends all but 50 between this pick's read of the wallet and its write.
  const spent = racing(() => live.prepare('UPDATE draft_wallets SET balance = 50').run());
  const order = { kind: 'market', market: PLAYER, outcome: 0, stake: 100, version: 0, priced: FIELD.at };
  const refused = await send(cookie, order);
  assert.deepEqual([refused.status, ((await refused.json()) as { reason: string }).reason], [409, 'funds']);
  assert.ok(spent());
  assert.deepEqual([(await mine(cookie)).balance, (await mine(cookie)).picks.length], [50, 0]);
  assert.equal(
    (await readEvent(live, SLUG))?.markets.find(m => m.id === PLAYER),
    undefined
  );
});

test('a first pick that an opening at another price beat is moved to that price, and charges nothing', async () => {
  await published();
  put(draftFeaturedKey(SLUG), FIELD);
  const cookie = await signIn('pat');
  const before = await mine(cookie);
  // A local pick opens the player from a field priced earlier, between this pick's read and its write.
  const earlier = fieldMarket((await readEvent(live, SLUG))!.row.state, { ...FIELD, at: 0 }, PLAYER)!;
  racing(async () => openStored(live, SLUG, (await readEvent(live, SLUG))!.row.sync, earlier));
  const order = { kind: 'market', market: PLAYER, outcome: 0, stake: 100, version: 0, priced: FIELD.at };
  const refused = (await (await send(cookie, order)).json()) as { reason: string; market: Market };
  assert.deepEqual([refused.reason, refused.market.pricedAt, refused.market.version], ['moved', 0, 0]);
  assert.equal((await mine(cookie)).balance, before.balance);
});

test('a house step read before a market opened keeps the market', async () => {
  await published();
  put(draftFeaturedKey(SLUG), FIELD);
  const before = (await readEvent(live, SLUG))!;
  assert.equal((await openMarket(PLAYER)).status, 200);
  postRound(1, false);
  const stepped = await step(readyOf(env)!, before, Date.now());
  assert.equal(stepped.row.state.round, 1);
  assert.ok(stepped.markets.some(m => m.id === PLAYER));
});

test('a step that settles a market while another opens keeps the settled one whole and the opened one open', async () => {
  await published();
  put(draftFeaturedKey(SLUG), FIELD);
  assert.equal((await openMarket(PLAYER)).status, 200);
  const before = (await readEvent(live, SLUG))!;
  const other = `cut:${FIELD.players.find(p => `cut:${p.key}` !== PLAYER)!.key}`;
  assert.equal((await openMarket(other)).status, 200);
  const settled = before.markets.map(m => (m.id === PLAYER ? { ...m, status: 'void' as const } : m));
  await writeStep(live, SLUG, before.row, {
    state: before.row.state,
    hash: 'stepped',
    markets: settled.filter(m => m.id === PLAYER).map(m => ({ ...m, seen: 0 })),
    all: settled
  });
  const after = (await readEvent(live, SLUG))!;
  assert.equal(after.row.hash, 'stepped');
  assert.deepEqual(
    after.markets.map(m => [m.id, m.status]),
    [
      [PLAYER, 'void'],
      [other, 'open']
    ]
  );
});

test('an event days away is upcoming, with no markets; with nothing scheduled there is no event', async () => {
  schedule(today(3), today(4));
  const ahead = await published();
  assert.equal(ahead.event, null);
  assert.equal(ahead.upcoming?.slug, SLUG);
  assert.deepEqual(ahead.markets, []);
  put(LIVE_SCHEDULE_KEY, { generatedAt: new Date().toISOString(), events: [] });
  assert.deepEqual(await published(), { season: '', event: null, upcoming: null, markets: [], more: [] });
});

test("an event days away opens once RK9's roster lists its players", async () => {
  schedule(today(3), today(4));
  assert.equal((await published()).event, null);
  put(draftFeaturedKey(SLUG), FIELD);
  assert.equal((await published()).event?.slug, SLUG);
  assert.equal((await openMarket(PLAYER)).status, 200);
});

test("a weekend's events are one board: the first carries the deck and card picks, each keeps its own", async () => {
  const sydney = {
    slug: 'sydney-2027',
    name: 'Sydney Regional Championships',
    kind: 'regional',
    rk9Id: 'SY01',
    pod: 2
  };
  const stuttgart = { slug: SLUG, name: 'Stuttgart', kind: 'regional', rk9Id: FIXTURE.index.rk9Id, pod: 2 };
  const days = { firstDay: openSaturday(), lastDay: today(1) };
  put(LIVE_SCHEDULE_KEY, {
    generatedAt: new Date().toISOString(),
    events: [
      { ...sydney, ...days },
      { ...stuttgart, ...days }
    ]
  });
  put(draftCardsKey('sydney-2027'), TIERED);
  const state = (await published()) as Published & { more: Published[] };
  assert.equal(state.event?.slug, SLUG);
  assert.deepEqual((state.event as { with?: unknown }).with, [
    { slug: 'sydney-2027', rk9Id: 'SY01', kind: 'regional' }
  ]);
  assert.equal(state.more[0].event?.slug, 'sydney-2027');
  assert.deepEqual(state.more[0].markets, []);
  const cookie = await signIn('pat');
  const card = { kind: 'card', card: 'MEG 114', stake: 50, revision: await quotedOn() };
  assert.equal((await send(cookie, { ...card, event: 'sydney-2027' })).status, 409);
  assert.equal((await send(cookie, card)).status, 200);
  const deck = { kind: 'deck', deck: 'Slowking', tier: 'day2', stake: 50, revision: '' };
  assert.equal((await send(cookie, { ...deck, event: 'sydney-2027' })).status, 409);
  assert.equal((await send(cookie, deck)).status, 200);
});

test('an event without a card book stays closed', async () => {
  files.delete(draftCardsKey(SLUG));
  const state = await published();
  assert.equal(state.event, null);
  assert.equal(state.upcoming?.slug, SLUG);
});

test('a pick needs a session from this site', async () => {
  await withPlayers();
  const order = { kind: 'market', market: PLAYER, outcome: 0, stake: 100, version: 0 };
  assert.equal((await send('', order)).status, 401);
  const cookie = await signIn('pat');
  assert.equal((await send(cookie, order, 'https://evil.test')).status, 403);
});

test('a signed-in pick charges the wallet and moves the shared market; a stale version is refused', async () => {
  await withPlayers();
  const cookie = await signIn('pat');
  const placed = await send(cookie, { kind: 'market', market: PLAYER, outcome: 0, stake: 100, version: 0 });
  assert.equal(placed.status, 200);
  const { wallet, market } = (await placed.json()) as { wallet: Wallet; market: Market };
  assert.equal(wallet.balance, START_BALANCE - wallet.picks[0].charge);
  assert.equal(market.version, 1);
  assert.equal((await published()).markets.find(m => m.id === PLAYER)?.version, 1);

  const stale = await send(cookie, { kind: 'market', market: PLAYER, outcome: 0, stake: 100, version: 0 });
  assert.equal(stale.status, 409);
  assert.equal(((await stale.json()) as { reason: string }).reason, 'moved');
  assert.equal((await mine(cookie)).picks.length, 1);
});

test('a card pick takes the stake at the posted odds, and a safe pick takes any stake the wallet has', async () => {
  await published();
  const cookie = await signIn('pat');
  const revision = await quotedOn();
  const boss = await send(cookie, { kind: 'card', card: 'MEG 114', stake: 80, revision });
  assert.equal(boss.status, 200);
  const { wallet } = (await boss.json()) as { wallet: Wallet };
  assert.equal(wallet.balance, START_BALANCE - 80);
  assert.equal(wallet.cardPicks[0].safe, true);
  const more = await send(cookie, { kind: 'card', card: 'MEG 114', stake: 300, revision });
  assert.equal(more.status, 200);
});

/** The account's wallet row: what it holds and what rides on open picks. */
const walletRow = (account: string) => ({
  ...(live.raw.prepare('SELECT balance, riding FROM draft_wallets WHERE account = ?').get(account) as object)
});

test('a second card pick on the same card merges into the open one, which changes to a new total or cancels', async () => {
  await published();
  const cookie = await signIn('pat');
  const revision = await quotedOn();
  const boss = { kind: 'card', card: 'MEG 114', revision };
  assert.equal((await send(cookie, { ...boss, stake: 80 })).status, 200);
  assert.equal((await send(cookie, { ...boss, stake: 300 })).status, 200);
  const merged = await mine(cookie);
  assert.deepEqual(
    merged.cardPicks.map(p => p.stake),
    [380]
  );
  assert.deepEqual(walletRow('id-pat'), { balance: START_BALANCE - 380, riding: 380 });

  assert.equal((await send(cookie, { ...boss, stake: 100, total: true })).status, 200);
  assert.deepEqual(
    (await mine(cookie)).cardPicks.map(p => [p.id, p.stake]),
    [[merged.cardPicks[0].id, 100]]
  );
  // A cancel names no card book: it gives back the stake whatever the odds have done since.
  assert.equal((await send(cookie, { kind: 'card', card: 'MEG 114', stake: 0, total: true })).status, 200);
  assert.deepEqual((await mine(cookie)).cardPicks, []);
  assert.deepEqual(walletRow('id-pat'), { balance: START_BALANCE, riding: 0 });
});

test("a cancelled market pick sells back at the market's version, which it moves", async () => {
  await withPlayers();
  const cookie = await signIn('pat');
  const order = { kind: 'market', market: PLAYER, outcome: 0 };
  assert.equal((await send(cookie, { ...order, stake: 100, version: 0 })).status, 200);
  assert.equal((await send(cookie, { ...order, stake: 50, version: 1 })).status, 200);
  assert.equal((await mine(cookie)).picks.length, 1);
  const stale = await send(cookie, { ...order, stake: 0, total: true, version: 1 });
  assert.equal(((await stale.json()) as { reason: string }).reason, 'moved');
  const cancelled = await send(cookie, { ...order, stake: 0, total: true, version: 2 });
  assert.equal(cancelled.status, 200);
  assert.equal(((await cancelled.json()) as { market: Market }).market.version, 3);
  assert.deepEqual((await mine(cookie)).picks, []);
  // Nobody else picked, so it gives back all it cost.
  assert.deepEqual(walletRow('id-pat'), { balance: START_BALANCE, riding: 0 });
});

test('a change to an open pick another tab already changed lands nothing', async () => {
  await published();
  const cookie = await signIn('pat');
  const revision = await quotedOn();
  assert.equal((await send(cookie, { kind: 'card', card: 'MEG 114', stake: 80, revision })).status, 200);
  const [open] = (await mine(cookie)).cardPicks;
  const { row } = (await readEvent(live, SLUG))!;
  const at = { season: row.season, account: 'id-pat', slug: SLUG, seen: row.sync, weekend: weekendOf(row.state) };
  const outcome = { kind: 'card', key: 'MEG 114', path: '$.exact.copies', value: null, since: 0 } as const;
  const stale = { outcome, open: { id: open.id, stake: 50 }, pick: null, delta: -50 };
  assert.equal(await changePick(live, at, stale), null);
  // A row id freed and taken again by another outcome's pick isn't the pick a stale change read.
  const other = { ...stale, outcome: { ...outcome, key: 'MEG 115' }, open: { id: open.id, stake: 80 }, delta: -80 };
  assert.equal(await changePick(live, at, other), null);
  // With no open pick named, a second pick on the outcome can't open beside the first.
  const beside = { outcome, open: null, pick: { body: open, stake: 10, at: 0 }, delta: 10 };
  assert.equal(await changePick(live, at, beside), null);
  assert.deepEqual(
    (await mine(cookie)).cardPicks.map(p => p.stake),
    [80]
  );
  // The right one lands, and answers the wallet it leaves in the same trip.
  const { db, trips } = countingTrips(live);
  const landed = await changePick(db, at, { ...stale, open: { id: open.id, stake: 80 }, delta: -80 });
  assert.equal(trips(), 1);
  assert.deepEqual(JSON.parse(landed!), await mine(cookie));
});

test('a pick is saved and answered in one trip, after the two that read its event and wallet', async () => {
  await withPlayers();
  const cookie = await signIn('pat');
  const orders = [
    { kind: 'market', market: PLAYER, outcome: 0, version: 0, stake: 10 },
    { kind: 'deck', deck: 'Slowking', tier: 'cut', revision: '', stake: 10 },
    { kind: 'card', card: 'MEG 114', revision: await quotedOn(), stake: 10 },
    { kind: 'house' }
  ];
  for (const order of orders) {
    if (order.kind === 'house') {
      live.raw.exec('UPDATE draft_wallets SET balance = 0');
    }
    const { db, trips } = countingTrips(live);
    env = { ...env, LIVE_DB: db };
    assert.equal((await send(cookie, order)).status, 200);
    assert.equal(trips(), 3, order.kind);
  }
});

test('a whole stake only: a fractional market pick is refused', async () => {
  await withPlayers();
  const cookie = await signIn('pat');
  const order = { kind: 'market', market: PLAYER, outcome: 0, version: 0 };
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
  const table = opened.markets.find(m => m.kind === 'match')!;
  const winner = FIXTURE.rounds[1].matches.find(m => m.table === table.table)!.seats.findIndex(s => s.result === 'win');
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
  await send(sam, { kind: 'card', card: 'MEG 114', stake: 50, revision: await quotedOn() });
  live.raw.prepare("INSERT INTO draft_wallets (season, account, balance) VALUES ('2027', 'id-pat', 1200)").run();
  const board = (await (await call(leaderboard.onRequestGet, '/api/draft/leaderboard', { cookie: sam })).json()) as {
    players: number;
    top: { handle: string; points: number; rank: number }[];
    mine: { handle: string; points: number; rank: number };
  };
  assert.equal(board.players, 2);
  assert.deepEqual(board.top, [
    { handle: 'pat', points: 1200, rank: 1, week: null },
    { handle: 'sam', points: 1000, rank: 2, week: 0 }
  ]);
  assert.deepEqual(board.mine, { handle: 'sam', points: 1000, rank: 2 });
  const anonymous = (await (await call(leaderboard.onRequestGet, '/api/draft/leaderboard')).json()) as { mine: null };
  assert.equal(anonymous.mine, null);
});

/** A pick row as a settlement leaves it, or open with `paid` null. */
function pickRow(account: string, slug: string, row: { stake: number; paid: number | null; kind?: string }) {
  const result = row.paid === null ? null : row.paid > 0 ? 'won' : 'lost';
  const body = JSON.stringify({ slug, card: 'MEG 114', stake: row.stake, ...(result ? { result } : {}) });
  live.raw
    .prepare(
      'INSERT INTO draft_picks (season, account, slug, kind, market, body, stake, at, result, paid) ' +
        "VALUES ('2027', ?, ?, ?, 'MEG 114', ?, ?, 0, ?, ?)"
    )
    .run(account, slug, row.kind ?? 'card', body, row.stake, result, row.paid);
}

interface Ranks {
  top: { handle: string; week: number | null }[];
  weekend: { slugs: string[]; done: boolean } | null;
}
const ranks = async () => (await (await call(leaderboard.onRequestGet, '/api/draft/leaderboard')).json()) as Ranks;

/** Settles the account's open picks, oldest first, each paying what `paid` gives, on `weekend`; their charges. */
async function settleOpen(account: string, paid: number[], weekend: string): Promise<number[]> {
  const rows = live.raw
    .prepare('SELECT id, body, stake FROM draft_picks WHERE account = ? AND result IS NULL ORDER BY id')
    .all(account) as { id: number; body: string; stake: number }[];
  const settled = rows.slice(0, paid.length).map((row, i) => {
    const result = paid[i] > 0 ? 'won' : 'lost';
    return [row.id, result, paid[i], { ...JSON.parse(row.body), result }];
  });
  await settlePicks(live, weekend, settled as never);
  return rows.map(row => row.stake);
}

test("the leaderboard nets each player's settled picks this weekend, open picks counting nothing, from the first", async () => {
  await withPlayers();
  const weekend = weekendOf({ firstDay: openSaturday(), kind: 'regional' });
  const [pat, sam] = [await signIn('pat'), await signIn('sam')];
  await signIn('kim');
  // Kim's last pick was an earlier weekend's.
  live.raw
    .prepare(
      "INSERT INTO draft_wallets (season, account, balance, weekend, week) VALUES ('2027', 'id-kim', 1000, '2026-01-03', 40)"
    )
    .run();
  assert.equal((await ranks()).weekend, null);
  const player = { kind: 'market', market: PLAYER, outcome: 0 };
  await send(pat, { ...player, stake: 100, version: 0 });
  await send(pat, { ...player, stake: 50, version: 1 });
  await send(sam, { ...player, stake: 80, version: 2 });
  const [charge] = await settleOpen('id-pat', [250], weekend);
  const [lost] = await settleOpen('id-sam', [0], weekend);
  // A late settlement from an earlier weekend leaves this one's net alone.
  await settleOpen('id-pat', [0], '2026-01-03');
  const board = await ranks();
  assert.deepEqual(board.weekend, { slugs: [SLUG], done: false });
  assert.deepEqual(Object.fromEntries(board.top.map(row => [row.handle, row.week])), {
    kim: null,
    pat: 250 - charge,
    sam: -lost
  });
});

test('the weekend is done once every event on the board has finished and its lists have settled every pick', async () => {
  await withPlayers();
  const cookie = await signIn('pat');
  await send(cookie, { kind: 'market', market: PLAYER, outcome: 0, stake: 100, version: 0 });
  assert.equal((await ranks()).weekend?.done, false);
  postRound(18, true);
  assert.equal((await ranks()).weekend?.done, false);
  put(draftListsKey(FIXTURE.index.rk9Id), LISTS_JSON);
  assert.equal((await ranks()).weekend?.done, true);
});

test('between weekends, the weekend column keeps the board last played until the next one opens', async () => {
  await withPlayers();
  const cookie = await signIn('pat');
  await send(cookie, { kind: 'market', market: PLAYER, outcome: 0, stake: 100, version: 0 });
  postRound(18, true);
  put(draftListsKey(FIXTURE.index.rk9Id), LISTS_JSON);
  const played = await ranks();
  // Next weekend's event is scheduled, its picks not yet open.
  put(LIVE_SCHEDULE_KEY, {
    generatedAt: new Date().toISOString(),
    events: [
      { slug: 'next-2027', name: 'Next', kind: 'regional', rk9Id: 'NX1', pod: 2, firstDay: today(8), lastDay: today(9) }
    ]
  });
  const between = await ranks();
  assert.deepEqual(between.weekend, { slugs: [SLUG], done: true });
  assert.deepEqual(between.top, played.top);
  assert.notEqual(between.top[0].week, null);
});

test("a player's picks answer open and settled ones alike, with their events' names", async () => {
  await published();
  await signIn('pat');
  pickRow('id-pat', SLUG, { stake: 100, paid: 250 });
  pickRow('id-pat', SLUG, { stake: 50, paid: null });
  pickRow('id-pat', SLUG, { stake: 30, paid: null, kind: 'market' });
  const answer = async (query: string) => (await call(picks.onRequestGet, `/api/draft/picks?${query}`)).json();
  const { wallet, events } = (await answer('player=pat&season=2027')) as { wallet: Wallet; events: unknown };
  assert.deepEqual(
    wallet.cardPicks.map(p => [p.stake, p.result ?? null]),
    [
      [100, 'won'],
      [50, null]
    ]
  );
  assert.equal(wallet.picks.length, 1);
  assert.deepEqual(events, [{ slug: SLUG, name: 'Stuttgart Regional Championships' }]);
  assert.equal((await call(picks.onRequestGet, '/api/draft/picks?player=nobody&season=2027')).status, 404);
});

test('the leaderboard settles an earlier event whose lists post after the next board took over', async () => {
  await published();
  const cookie = await signIn('pat');
  await send(cookie, { kind: 'card', card: 'MEG 114', stake: 50, revision: await quotedOn() });
  postRound(18, true);
  await published();
  // Next weekend's event is on the schedule by the time Stuttgart's lists post.
  put(LIVE_SCHEDULE_KEY, {
    generatedAt: new Date().toISOString(),
    events: [
      { slug: 'next-2027', name: 'Next', kind: 'regional', rk9Id: 'NX1', pod: 2, firstDay: today(8), lastDay: today(9) }
    ]
  });
  put(draftListsKey(FIXTURE.index.rk9Id), LISTS_JSON);
  const board = (await (await call(leaderboard.onRequestGet, '/api/draft/leaderboard', { cookie })).json()) as {
    top: { handle: string; points: number }[];
  };
  // Boss's Orders made Stuttgart's top cut: the safe pick paid 55 on 50, its weekend's net while the next waits to open.
  assert.deepEqual(board.top, [{ handle: 'pat', points: START_BALANCE - 50 + 55, rank: 1, week: 5 }]);
});

test('two settlements racing for the same picks pay them once', async () => {
  await withPlayers();
  const cookie = await signIn('pat');
  await send(cookie, { kind: 'market', market: PLAYER, outcome: 0, stake: 100, version: 0 });
  live.raw
    .prepare("UPDATE draft_markets SET status = 'settled', body = json_set(body, '$.status', 'settled', '$.result', 0)")
    .run();
  assert.ok(await readEvent(live, SLUG));
  const due = await duePicks(live, SLUG, { listed: [], keys: [] }, 10);
  assert.equal(due.length, 1);
  const body = JSON.parse(due[0].body) as { payout: number };
  const settled = [[due[0].id, 'won', body.payout, { ...body, result: 'won' }]] as never;
  await settlePicks(live, '', settled);
  await settlePicks(live, '', settled);
  const wallet = await mine(cookie);
  assert.equal(wallet.balance, START_BALANCE - wallet.picks[0].charge + body.payout);
});

test('a late second start of the event changes nothing, even after a pick has moved its market', async () => {
  await withPlayers();
  const cookie = await signIn('pat');
  await send(cookie, { kind: 'market', market: PLAYER, outcome: 0, stake: 100, version: 0 });
  // A request that read no event before the pick lands its start after it.
  const { row, markets } = (await readEvent(live, SLUG))!;
  await createEvent(
    live,
    row.season,
    row.state,
    markets.map(m => ({ ...m, version: 0 }))
  );
  const after = (await readEvent(live, SLUG))!;
  assert.equal(after.row.sync, row.sync);
  assert.equal(after.markets.find(m => m.id === PLAYER)?.version, 1);
});

test('a house step that read a market a pick has moved since lands nothing, so the next one starts from the pick', async () => {
  await withPlayers();
  const cookie = await signIn('pat');
  const stored = (await readEvent(live, SLUG))!;
  const player = stored.markets.find(m => m.id === PLAYER)!;
  await send(cookie, { kind: 'market', market: PLAYER, outcome: 0, stake: 100, version: 0 });
  const settled = { ...player, status: 'settled' as const, result: 1, seen: player.version };
  await writeStep(live, SLUG, stored.row, {
    state: { ...stored.row.state, round: 3 },
    hash: 'later',
    markets: [settled],
    all: [settled]
  });
  const after = (await readEvent(live, SLUG))!;
  assert.equal(after.row.sync, stored.row.sync);
  assert.equal(after.row.state.round, 0);
  assert.deepEqual(
    [after.markets.find(m => m.id === PLAYER)?.status, after.markets.find(m => m.id === PLAYER)?.version],
    ['open', 1]
  );
});

test('a card pick names the book it was quoted on, and one on an older book is refused', async () => {
  put(draftCardsKey(SLUG), { ...TIERED, revision: 'b' });
  await published();
  const cookie = await signIn('pat');
  const card = { kind: 'card', card: 'MEG 114', stake: 50 };
  const stale = await send(cookie, { ...card, revision: await quotedOn('a') });
  assert.equal(stale.status, 409);
  assert.equal(((await stale.json()) as { reason: string }).reason, 'moved');
  assert.equal((await send(cookie, card)).status, 409);
  assert.equal((await send(cookie, { ...card, revision: await quotedOn('b') })).status, 200);
});

test('a card pick quoted before round 1 paired is refused once the field it counts over is known', async () => {
  await published();
  const cookie = await signIn('pat');
  // Quoted on the estimate of a regional's day 2, then round 1 pairs while card picks are still open.
  const before = await quotedOn();
  postRound(1, false);
  await published();
  const order = { kind: 'card', card: 'PBL 062', stake: 90 };
  const stale = await send(cookie, { ...order, revision: before });
  assert.equal(stale.status, 409);
  assert.equal(((await stale.json()) as { reason: string }).reason, 'moved');
  const placed = await send(cookie, { ...order, revision: await quotedOn() });
  assert.equal(placed.status, 200);
  const { wallet } = (await placed.json()) as { wallet: Wallet };
  const { state } = (await readEvent(live, SLUG))!.row;
  const bastiodon = cardList(BOOK_JSON).find(c => c.uid === 'PBL 062')!;
  assert.deepEqual(wallet.cardPicks[0].odds, cardOdds(bastiodon, cardSizes(state)));
});

/** Rows the live database has changed since it opened. */
const writes = () => (live.raw.prepare('SELECT total_changes() AS n').get() as { n: number }).n;

test('a colo shares one read of the board under the index the browser saw, but not one still paying picks, and the ranks under the settlements it saw', async () => {
  const kept = new Map<string, Response>();
  const cache = {
    match: (key: string) => Promise.resolve(kept.get(key)?.clone()),
    put: (key: string, response: Response) => Promise.resolve(void kept.set(key, response))
  };
  // Opened before the colo keeps a copy, so the copy holds the market.
  await withPlayers();
  const reads: string[] = [];
  const { prepare } = live;
  live.prepare = (sql: string) => {
    reads.push(sql);
    return prepare(sql);
  };
  Object.assign(globalThis, { caches: { default: cache } });
  try {
    const cookie = await signIn('pat');
    const version = async (v = '') =>
      ((await (await call(season.onRequestGet, `/api/draft/season${v}`)).json()) as Published).markets.find(
        m => m.id === PLAYER
      )?.version;
    assert.equal(await version(), 0);
    await send(cookie, { kind: 'market', market: PLAYER, outcome: 0, stake: 100, version: 0 });
    const asked = reads.length;
    // Shared: the pick isn't in the copy, which the browser that made it keeps from the pick's answer.
    assert.equal(await version(), 0);
    assert.equal(reads.length, asked);
    // A browser that saw the index move asks under its version, and gets a read from after it.
    postRound(1, false);
    assert.equal(await version('?v=1.0.0'), 1);
    // Paying picks: each read carries the payout on until it's done.
    postRound(1, true);
    live.raw.prepare("UPDATE draft_events SET state = json_set(state, '$.settling', json('true'))").run();
    const paying = async () => (await call(season.onRequestGet, '/api/draft/season?v=1.1.0')).json();
    await paying();
    const settling = reads.length;
    await paying();
    assert.ok(reads.length > settling);
    // The ranks are shared under the settlements a browser saw, and read again under new ones.
    const ranks = async (at: string) => {
      await call(leaderboard.onRequestGet, `/api/draft/leaderboard?at=${at}`);
      return reads.length;
    };
    const ranked = await ranks('a');
    assert.equal(await ranks('a'), ranked);
    assert.ok((await ranks('b')) > ranked);
  } finally {
    Object.assign(globalThis, { caches: undefined });
    live.prepare = prepare;
  }
});

test('after the final and before the lists, reading the event writes nothing', async () => {
  await published();
  postRound(18, true);
  await published();
  const before = writes();
  await published();
  await published();
  assert.equal(writes(), before);
  put(draftListsKey(FIXTURE.index.rk9Id), LISTS_JSON);
  await published();
  assert.ok(writes() > before);
});

test('payouts past one batch carry on with the next read, even when nothing else has moved', async () => {
  await withPlayers();
  live.raw
    .prepare("INSERT INTO draft_wallets (season, account, balance, riding) VALUES ('2027', 'id-pat', 0, 501)")
    .run();
  const pick = JSON.stringify({ slug: SLUG, market: PLAYER, outcome: 0, shares: 2, charge: 1, payout: 200, at: 0 });
  const insert = live.raw.prepare(
    "INSERT INTO draft_picks (season, account, slug, kind, market, body, stake, at) VALUES ('2027', 'id-pat', ?, 'market', ?, ?, 1, 0)"
  );
  for (let i = 0; i < 501; i += 1) {
    insert.run(SLUG, PLAYER, pick);
  }
  const open = () =>
    live.raw.prepare('SELECT COUNT(*) AS n FROM draft_picks WHERE result IS NULL').get() as { n: number };
  postRound(18, true);
  put(draftListsKey(FIXTURE.index.rk9Id), LISTS_JSON);
  await published();
  assert.equal(open().n, 1);
  await published();
  assert.equal(open().n, 0);
  assert.equal((await readEvent(live, SLUG))?.row.state.settling, undefined);
});

test('a weekend board keeps its first event, and its shared picks, until the whole weekend is over', async () => {
  const saturday = openSaturday();
  const sunday = new Date(Date.parse(saturday) + DAY).toISOString().slice(0, 10);
  const monday = new Date(Date.parse(saturday) + 2 * DAY).toISOString().slice(0, 10);
  const event = (slug: string, lastDay: string) => ({
    slug,
    name: slug,
    kind: 'regional',
    rk9Id: slug,
    pod: 2,
    firstDay: saturday,
    lastDay
  });
  put(LIVE_SCHEDULE_KEY, {
    generatedAt: new Date().toISOString(),
    events: [event('atlanta-2027', sunday), event('sydney-2027', monday)]
  });
  put(draftCardsKey('atlanta-2027'), TIERED);
  put(draftCardsKey('sydney-2027'), TIERED);
  const realNow = Date.now;
  try {
    // A day and a half past Sunday, Atlanta is over where it was held; Sydney, listed to Monday, isn't.
    Date.now = () => Date.parse(sunday) + 37 * 3_600_000;
    const state = (await published()) as Published & { more: Published[] };
    assert.equal(state.event?.slug, 'atlanta-2027');
    assert.deepEqual((state.event as { with?: { slug: string }[] }).with?.[0].slug, 'sydney-2027');
    assert.equal(state.more[0].event?.slug, 'sydney-2027');
  } finally {
    Date.now = realNow;
  }
});

test("one account can't push a shared price for another to take: bob moves a player's chance 10 points a round at most", async () => {
  await withPlayers();
  postRound(1, false);
  await published();
  postRound(1, true);
  const player = (await published()).markets.find(m => m.kind === 'cut')!;
  const [bob, carol] = [await signIn('bob'), await signIn('carol')];
  const yes = { kind: 'market', market: player.id, outcome: 0 };
  // Bob's 300 would move it past the 10-point cap, for carol to take the other side cheap.
  const pushed = await send(bob, { ...yes, stake: 300, version: player.version });
  assert.equal(pushed.status, 409);
  assert.equal(((await pushed.json()) as { reason: string }).reason, 'stake');
  const room = moveRoom(player, 0, [], SLUG);
  assert.ok(room > 0 && room < 300);
  assert.equal((await send(bob, { ...yes, stake: room, version: player.version })).status, 200);
  const moved = (await published()).markets.find(m => m.id === player.id)!;
  assert.ok(prices(moved.q, moved.b)[0] - prices(player.q, player.b)[0] <= MOVE_CAP);
  // Bob's room is spent until the house prices it again; carol's isn't.
  assert.equal((await send(bob, { ...yes, stake: 5, version: moved.version })).status, 409);
  assert.equal((await send(carol, { ...yes, stake: 5, version: moved.version })).status, 200);
  postRound(2, false);
  await published();
  postRound(2, true);
  const repriced = (await published()).markets.find(m => m.id === player.id)!;
  assert.equal((await send(bob, { ...yes, stake: 5, version: repriced.version })).status, 200);
});

test('a top cut hit settles on a partial list, while a deck pick waits for every cut list, writing nothing meanwhile', async () => {
  await published();
  const cookie = await signIn('pat');
  await send(cookie, { kind: 'deck', deck: 'Slowking', tier: 'cut', stake: 100, revision: '' });
  await send(cookie, { kind: 'card', card: 'MEG 114', stake: 50, revision: await quotedOn() });
  postRound(18, true);
  const partial = { coverage: { cut: 0.9, t128: 0.9, day2: 0.9 }, final: false };
  put(draftListsKey(FIXTURE.index.rk9Id), { ...LISTS, ...partial });
  await published();
  // Boss's Orders is in the cut lists posted so far; a missing list can't take that back.
  const waiting = await mine(cookie);
  assert.deepEqual([waiting.deckPicks[0].result, waiting.cardPicks[0].result], [undefined, 'won']);
  const before = writes();
  await published();
  assert.equal(writes(), before);
  put(draftListsKey(FIXTURE.index.rk9Id), LISTS_JSON);
  await published();
  // Two of the thirteen cut decks were Slowking, against its predicted share.
  const settled = await mine(cookie);
  const paid = deckPays(100, waiting.deckPicks[0].predicted, [2 / 13]);
  assert.deepEqual([settled.deckPicks[0].paid, settled.cardPicks[0].paid], [paid, waiting.cardPicks[0].paid]);
  assert.ok(paid > 100);
});

test('a hit whose bonus can still grow waits for the full lists, and pays what complete lists first would have', async () => {
  await published();
  const cookie = await signIn('pat');
  // Wondrous Patch pays more for more decks and a better finish: three cut decks, the champion's among them.
  const placed = await send(cookie, { kind: 'card', card: 'PFL 094', stake: 100, revision: await quotedOn() });
  assert.equal(placed.status, 200, await placed.clone().text());
  postRound(18, true);
  const patch = LISTS.cards['PFL 094'];
  const early = { ...patch, cut: { decks: 1, placement: 'cut' as const, copies: 4 } };
  put(draftListsKey(FIXTURE.index.rk9Id), {
    ...LISTS,
    cards: { ...LISTS.cards, 'PFL 094': early },
    coverage: { cut: 0.9, t128: 0.9, day2: 0.9 },
    final: false
  });
  await published();
  assert.equal((await mine(cookie)).cardPicks[0].result, undefined);
  // Held, not due: the step that found the partial lists isn't left settling on it.
  assert.equal((await published()).event?.settling, undefined);
  put(draftListsKey(FIXTURE.index.rk9Id), LISTS_JSON);
  await published();
  const [pick] = (await mine(cookie)).cardPicks;
  assert.deepEqual([pick.result, pick.paid], ['won', settleCard(pick, [patch.cut!]).paid]);
  assert.equal(pick.paid, 225);
});

test("a weekend's parlay waits for each event's champion's list: a partial Sydney list showing another count leaves it open", async () => {
  const days = { kind: 'regional', pod: 2, firstDay: openSaturday(), lastDay: today(1) };
  put(LIVE_SCHEDULE_KEY, {
    generatedAt: new Date().toISOString(),
    events: [
      { slug: SLUG, name: 'Stuttgart', rk9Id: FIXTURE.index.rk9Id, ...days },
      { slug: 'sydney-2027', name: 'Sydney', rk9Id: 'SY01', ...days }
    ]
  });
  put(draftCardsKey('sydney-2027'), TIERED);
  await published();
  const cookie = await signIn('pat');
  const parlay = { kind: 'card', card: 'MEG 131', stake: 40, exact: 4, revision: await quotedOn() };
  assert.equal((await send(cookie, parlay)).status, 200);
  assert.equal((await send(cookie, { ...parlay, exact: 3 })).status, 200);
  postRound(18, true);
  const final = { ...roundOf(18, true), updatedAt: new Date().toISOString() };
  put('live/v1/sydney-2027/r18.json', final);
  put('live/v1/sydney-2027/index.json', { ...indexAt(18, true), updatedAt: final.updatedAt });
  // Sydney's best cut list so far, the finalist's, runs three Ultra Ball; the champion's, still missing, runs four.
  const ultra = LISTS.cards['MEG 131'];
  const three = { ...ultra, cut: { ...ultra.cut!, placement: 'finals' as const, copies: 3 } };
  put(draftListsKey(FIXTURE.index.rk9Id), LISTS_JSON);
  put(draftListsKey('SY01'), {
    ...LISTS,
    cards: { ...LISTS.cards, 'MEG 131': three },
    coverage: { cut: 0.9, t128: 0.9, day2: 0.9 },
    final: false
  });
  await published();
  const parlays = (await mine(cookie)).cardPicks;
  const on = (copies: number) => parlays.find(p => p.exact?.copies === copies)!;
  // Neither count is settled at Sydney until its champion's list, or the whole top cut, is in.
  assert.deepEqual([on(4).result, on(3).result], [undefined, undefined]);
  // Kept with the pick, so My picks names both events once the board moves on.
  assert.deepEqual(on(4).board, ['Stuttgart', 'Sydney']);
  put(draftListsKey('SY01'), LISTS_JSON);
  await published();
  // Four copies at both events: the full payout, and three is a miss.
  const settled = (await mine(cookie)).cardPicks;
  const paid = settled.find(p => p.exact?.copies === 4)!;
  assert.deepEqual([paid.result, paid.outcomes?.length], ['won', 2]);
  assert.equal(settled.find(p => p.exact?.copies === 3)!.result, 'lost');
});

/** Seed four events with a pending pick each, run `read` once a minute four times, and check all four were read. */
async function catchesUpEveryEvent(read: () => Promise<unknown>): Promise<void> {
  const slugs = ['a-2027', 'b-2027', 'c-2027', 'd-2027'];
  for (const slug of slugs) {
    await createEvent(live, '2027', eventState({ slug }), []);
    live.raw
      .prepare(
        "INSERT INTO draft_picks (season, account, slug, kind, market, body, stake, at) VALUES ('2027', 'id-pat', ?, 'card', 'x', '{}', 1, 0)"
      )
      .run(slug);
  }
  const keys = new Set<string>();
  const { get } = env.REPORTS!;
  env.REPORTS = {
    get: key => {
      keys.add(key);
      return get(key);
    }
  };
  const realNow = Date.now;
  const start = realNow();
  try {
    for (let minute = 0; minute < 4; minute += 1) {
      Date.now = () => start + minute * 60_000;
      await read();
    }
  } finally {
    Date.now = realNow;
  }
  assert.deepEqual(
    slugs.filter(slug => keys.has(`live/v1/${slug}/index.json`)),
    slugs
  );
}

test('the leaderboard catches up every pending event in turn, not always the same three', () =>
  catchesUpEveryEvent(() => call(leaderboard.onRequestGet, '/api/draft/leaderboard')));

test('reading My picks catches up every pending event in turn, not always the same three', async () => {
  const cookie = await signIn('pat');
  await catchesUpEveryEvent(() => mine(cookie));
});

test('a wallet written by the database reads as the one built here, and a pick is checked against its outcome alone', async () => {
  const add = live.prepare(
    'INSERT INTO draft_picks (season, account, slug, kind, market, body, stake, at, result) VALUES (?, ?, ?, ?, ?, ?, 5, 1, ?)'
  );
  const kinds = [
    ['market', 'cut:a', { slug: SLUG, market: 'cut:a', outcome: 0, about: 'Zoë "Z" O\u2019Neil', charge: 5, at: 1 }],
    ['deck', 'cut:Dragapult', { slug: SLUG, deck: 'Dragapult', tier: 'cut', stake: 5, at: 1 }],
    ['card', 'MEG/114', { slug: SLUG, card: 'MEG/114', exact: { copies: 2 }, stake: 5, at: 1 }],
    ['house', 'house', { slug: SLUG, card: 'MEG/114' }]
  ] as const;
  // Settled ones first, so an answer in any order but the picks' own shows.
  for (const [kind, key, body] of [...kinds.slice(0, 3), ...kinds]) {
    const settled = live.prepare("SELECT count(*) AS n FROM draft_picks WHERE account = 'a'").bind();
    const { n } = (await settled.first<{ n: number }>()) ?? { n: 0 };
    const result = n < 3 ? 'won' : null;
    await add.bind('s', 'a', SLUG, kind, key, JSON.stringify({ ...body, ...(result && { result }) }), result).run();
  }
  await add.bind('s', 'someone else', SLUG, 'market', 'cut:a', JSON.stringify(kinds[0][2]), null).run();

  // Enough far on to need rows of their own.
  live.raw
    .prepare(
      'INSERT INTO draft_picks (id, season, account, slug, kind, market, body, stake, at, result) ' +
        "SELECT 12000 + key, 's', 'a', ?, 'deck', 'd', ?, 5, 1, 'won' FROM json_each(?)"
    )
    .run(SLUG, JSON.stringify({ ...kinds[1][2], result: 'won' }), JSON.stringify(Array(2000).fill(0)));

  const wallet = await readWallet(live, 's', 'a');
  assert.equal(wallet.picks.length, 2);
  assert.equal(wallet.deckPicks.length, 2002);
  const rows = answered();
  assert.deepEqual(JSON.parse(await walletJson(env.LIVE_DB!, 's', 'a')), wallet);
  const held = rows.flatMap(r => ('picks' in r ? [(JSON.parse(`[${String(r.picks)}]`) as unknown[]).length] : []));
  assert.ok(Math.max(...held) <= 1000, 'D1 refuses a string over 2 MB');
  assert.deepEqual(JSON.parse(await walletJson(live, 's', 'nobody')), await readWallet(live, 's', 'nobody'));

  const at = { season: 's', account: 'a', slug: SLUG, seen: '', weekend: '' };
  const none = { ...wallet, picks: [], deckPicks: [], cardPicks: [], house: [] };
  assert.deepEqual(await readHolding(live, at, 'market', 'cut:a'), { ...none, picks: wallet.picks.slice(1) });
  assert.deepEqual(await readHolding(live, at, 'card', 'MEG/114'), { ...none, cardPicks: wallet.cardPicks.slice(1) });
});

test("a pick reads the account's picks on its own outcome, not its season", async () => {
  await withPlayers();
  const cookie = await signIn('pat');
  const orders = [
    { kind: 'market', market: PLAYER, outcome: 0 },
    { kind: 'deck', deck: 'Slowking', tier: 'cut', revision: '' },
    { kind: 'card', card: 'MEG 114', revision: await quotedOn() }
  ];
  const rows = answered();
  for (const version of [0, 1]) {
    for (const order of orders) {
      assert.equal((await send(cookie, { ...order, version, stake: 10 })).status, 200);
    }
  }
  // The first of each finds none, and the second its own.
  assert.deepEqual(
    rows.filter(r => 'kind' in r && 'body' in r).map(r => r.kind),
    ['market', 'deck', 'card']
  );
});

test('the card book is parsed once, and again once its file changes', async () => {
  let etag = 'a';
  let parses = 0;
  let fails = false;
  const text = () => {
    if (fails) {
      return Promise.reject(new Error('cut off'));
    }
    parses += 1;
    return Promise.resolve(JSON.stringify(TIERED));
  };
  const book = () => readBoardBook({ get: () => Promise.resolve({ etag, text }) }, [{ slug: SLUG, kind: 'regional' }]);
  const first = await book();
  assert.ok(first);
  assert.equal(await book(), first);
  assert.equal(parses, 1);
  etag = 'b';
  assert.notEqual(await book(), first);
  assert.equal(parses, 2);
  // A read cut off is tried again, not kept as no book.
  etag = 'c';
  fails = true;
  assert.equal(await book(), null);
  fails = false;
  assert.ok(await book());
});
