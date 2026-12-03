import assert from 'node:assert/strict';
import test from 'node:test';

import {
  aboutOf,
  cardGate,
  cardSizes,
  changeCardPick,
  changeDeckPick,
  changeMarketPick,
  deckGate,
  type DeckInfo,
  type DeckPick,
  finishBonus,
  gate,
  HOUSE_AT_MOST,
  houseOffered,
  type ListOutcomes,
  type Market,
  newWallet,
  NO_LISTS,
  openCardPick,
  openMarket,
  openMarketPick,
  parOf,
  type Pick,
  pickPaid,
  quoteCard,
  quoteDeck,
  quotePick,
  riding,
  settleDeck,
  settledNet,
  settlePick,
  settleWallet,
  START_BALANCE,
  tierOffered,
  type Wallet
} from '../../shared/draft/book.ts';
import { exactMultiplier, isSafe, tierOf } from '../../shared/draft/cards.ts';
import { chancesOf } from '../../shared/draft/chances.ts';
import { PAIRED_MS, structureFor } from '../../shared/draft/event.ts';
import { prices, quote } from '../../shared/draft/lmsr.ts';
import { decksShown, fractionalOdds } from '../../src/pages/draft/view.ts';
import { newEvent, step } from '../__utils__/draft/event.ts';
import { makeSeasons } from '../__utils__/draft/season.ts';
import { CARD_LIST, day2Field, makePlayers, records, standings, STRUCTURE } from '../__utils__/draft/sim.ts';
import { eventState, REPLAY_EVENT } from '../__utils__/draft/state.ts';

const T = Date.parse('2026-11-28T09:00:00Z');
const field = { field: 2698 };
/** Round `round` posted at T, with its results in or not. */
const at = (round: number, complete: boolean) => eventState({ ...field, round, complete, postedAt: T });
const player = (overrides: Partial<Market> = {}) =>
  openMarket('cut', 'cut:a|DE', [0.2, 0.8], { names: ['A'], keys: ['a|DE'], ...overrides });
/** Between rounds, when player picks are open. */
const OPEN_AT = { event: at(1, true), now: T };
const STUTTGART = structureFor(field.field);

test('deck picks are open until round 1 pairs at any event on the board', () => {
  assert.equal(deckGate([eventState()]).open, true);
  assert.deepEqual(deckGate([eventState(), at(1, false)]), { open: false, note: 'Closed when round 1 paired' });
  assert.equal(deckGate([]).open, false);
});

/** A tracked deck predicted at `cut` copies of the cut of 13. */
const deckInfo = (label: string, cut: number): DeckInfo => ({
  label,
  icons: [],
  share: cut / 13,
  tiers: { day2: cut / 13, t128: cut / 13, cut: cut / 13 }
});
/** One event's lists, every one in, with these decks in the cut. */
const cutLists = (cut: Record<string, number>): ListOutcomes => ({
  ...NO_LISTS,
  final: false,
  decks: { day2: {}, t128: {}, cut },
  coverage: { day2: 1, t128: 1, cut: 1 }
});

test('a deck pick pays its stake times the copies in the finish over the copies predicted', () => {
  const lists = [cutLists({ Rare: 2, Big: 2, Other: 9 })];
  const order = { tier: 'cut' as const, stake: 100 };
  const rare = quoteDeck({ event: eventState(), now: T }, deckInfo('Rare', 0.5), order, newWallet('2027'));
  const big = quoteDeck({ event: eventState(), now: T }, deckInfo('Big', 4), order, newWallet('2027'));
  assert.ok(rare.ok && big.ok);
  assert.equal(rare.pick.copies.length, 1);
  assert.ok(Math.abs(rare.pick.copies[0] - 0.5) < 1e-9);
  assert.equal(settleDeck({ ...rare.pick, id: 1 }, lists, false).paid, 400);
  assert.equal(settleDeck({ ...big.pick, id: 2 }, lists, false).paid, 50);
  // No copies pays nothing.
  assert.deepEqual(settleDeck({ ...rare.pick, id: 1 }, [cutLists({ Big: 13 })], false).result, 'lost');
});

test('a top 128 deck pick is offered only where day 2 should hold 128, and refunded if its lists never count it', () => {
  const small = eventState({ field: 600 });
  assert.equal(tierOffered([small], 't128'), false);
  const order = { tier: 't128' as const, stake: 100 };
  assert.deepEqual(quoteDeck({ event: small, now: T }, deckInfo('Rare', 1), order, newWallet('2027')), {
    ok: false,
    reason: 'closed'
  });
  const big = eventState({ field: 2698 });
  assert.equal(tierOffered([big, small], 't128'), false);
  const quoted = quoteDeck({ event: big, now: T }, deckInfo('Rare', 1), order, newWallet('2027'));
  assert.ok(quoted.ok);
  const short = { ...cutLists({}), final: true, coverage: { day2: 0.97, t128: 0.9, cut: 1 } };
  assert.equal(settleDeck({ ...quoted.pick, id: 1 }, [short], true).result, 'refunded');
});

test("a weekend deck pick counts both events' copies and pays on the average share", () => {
  const board = [eventState(), eventState({ slug: 'las-vegas-2027', name: 'Las Vegas Regional Championships' })];
  const at = { event: board[0], now: T, board };
  const quoted = quoteDeck(at, deckInfo('Rare', 0.5), { tier: 'cut', stake: 100 }, newWallet('2027'));
  assert.ok(quoted.ok);
  assert.deepEqual(
    quoted.pick.copies.map(n => Math.round(n * 1e9) / 1e9),
    [0.5, 0.5]
  );
  // Two copies at one event and none at the other: one a weekend against half a copy predicted each.
  const lists = [cutLists({ Rare: 2, Other: 11 }), cutLists({ Other: 13 })];
  assert.equal(settleDeck({ ...quoted.pick, id: 1 }, lists, false).paid, 200);
  // Still waiting on one event's lists, it stays open.
  assert.equal(
    settleDeck({ ...quoted.pick, id: 1 }, [lists[0], { ...NO_LISTS, final: false }], false).result,
    undefined
  );
});

test('player picks are open between rounds and overnight, and shut during play', () => {
  assert.equal(gate(at(1, false), player(), T).open, false);
  assert.equal(gate(at(1, false), player(), T).note, 'Reopens when round 1 finishes');
  assert.equal(gate(at(1, true), player(), T).open, true);
  assert.equal(gate(at(8, true), player(), T).open, true);
});

test('top 128 and cut picks stay open between day 2 rounds until the cut; day 2 picks close when day 2 pairs', () => {
  const day2 = openMarket('day2', 'day2:a|DE', [0.5, 0.5], { names: ['A'], keys: ['a|DE'] });
  assert.equal(gate(at(9, true), player(), T).open, true);
  assert.equal(gate(at(13, false), player(), T).note, 'Reopens when round 13 finishes');
  assert.deepEqual(gate(at(9, false), day2, T), { open: false, note: 'Closed when day 2 began' });
  const cut = eventState({ ...field, round: 15, complete: true, cut: { from: 15, size: 16 } });
  assert.deepEqual(gate(cut, player(), T), { open: false, note: 'Closed when the top cut began' });
});

test('match picks open when a round pairs and close a few minutes later', () => {
  const match = openMarket('match', 'match:4:301', [0.5, 0.5], { round: 4, table: 301 });
  assert.equal(gate(at(4, false), match, T + PAIRED_MS - 1).open, true);
  assert.deepEqual(gate(at(4, false), match, T + PAIRED_MS), { open: false, note: 'Closed when the round started' });
  assert.equal(gate(at(5, false), match, T).open, false);
});

test('card picks close when round 1 starts', () => {
  assert.equal(cardGate(eventState(), T).open, true);
  assert.equal(cardGate(at(1, false), T + PAIRED_MS - 1).open, true);
  assert.deepEqual(cardGate(at(1, false), T + PAIRED_MS), { open: false, note: 'Closed when round 1 started' });
  assert.equal(cardGate(at(2, false), T).open, false);
});

test('a pick charges the quote and moves the price; a stale quote is refused', () => {
  const market = player();
  const quoted = quotePick(OPEN_AT, market, { outcome: 0, stake: 100, version: 0 }, newWallet('2027'));
  assert.ok(quoted.ok);
  assert.ok(quoted.filled.charge <= 100);
  assert.ok(prices(quoted.next.q, market.b)[0] > prices(market.q, market.b)[0]);
  assert.equal(quoted.next.version, 1);
  const stale = quotePick(OPEN_AT, quoted.next, { outcome: 0, stake: 100, version: 0 }, newWallet('2027'));
  assert.deepEqual(stale, { ok: false, reason: 'moved' });
});

test('a pick the wallet cannot cover is refused', () => {
  const quoted = quotePick(
    OPEN_AT,
    player(),
    { outcome: 0, stake: 100, version: 0 },
    { ...newWallet('2027'), balance: 50 }
  );
  assert.deepEqual(quoted, { ok: false, reason: 'funds' });
});

test('a pick on a market that has closed is refused', () => {
  const quoted = quotePick(
    { event: at(3, false), now: T + PAIRED_MS },
    player(),
    { outcome: 0, stake: 100, version: 0 },
    newWallet('2027')
  );
  assert.deepEqual(quoted, { ok: false, reason: 'closed' });
});

test('the house offer shows at 200 points or less, once an event, while deck picks are open', () => {
  const broke: Wallet = { ...newWallet('2027'), balance: HOUSE_AT_MOST };
  assert.equal(houseOffered(broke, [eventState()]), true);
  assert.equal(houseOffered({ ...broke, balance: HOUSE_AT_MOST + 1 }, [eventState()]), false);
  const taken = { ...broke, house: [{ slug: 'stuttgart-2027', card: 'MEG 114' }] };
  assert.equal(houseOffered(taken, [eventState()]), false);
  assert.equal(houseOffered(broke, [at(1, false)]), false);
});

test('a new season starts at the opening balance', () => {
  assert.equal(newWallet('2027').balance, START_BALANCE);
});

test('a settled market pays its winners, refunds a void, and the wallet adds up', () => {
  const settledAs = (id: string, result: number) => ({ ...player({ id }), status: 'settled' as const, result });
  const markets = [settledAs('cut:a|DE', 0), settledAs('cut:b|DE', 1)];
  let wallet = newWallet('2027');
  for (const [i, market] of markets.entries()) {
    const quoted = quotePick(
      OPEN_AT,
      player({ id: market.id }),
      { outcome: 0, stake: 100, version: 0 },
      newWallet('2027')
    );
    assert.ok(quoted.ok);
    const pick = {
      id: i + 1,
      slug: 'stuttgart-2027',
      market: market.id,
      about: { kind: 'cut' as const, names: ['A'] },
      ...quoted.filled,
      at: T
    };
    wallet = { ...wallet, balance: wallet.balance - pick.charge, picks: [...wallet.picks, pick] };
  }
  assert.equal(riding(wallet), wallet.picks[0].charge + wallet.picks[1].charge);
  const settled = settleWallet(wallet, new Map(markets.map(m => [`stuttgart-2027:${m.id}`, m])), new Map());
  assert.deepEqual(
    settled.picks.map(p => p.result),
    ['won', 'lost']
  );
  assert.equal(settled.balance, wallet.balance + wallet.picks[0].payout);
  assert.equal(settledNet(settled), settled.balance - START_BALANCE);
  assert.equal(settlePick(wallet.picks[0], { ...markets[0], status: 'void' }).result, 'refunded');
});

test('a player pick is always that they make it: the other side takes no picks', () => {
  assert.deepEqual(quotePick(OPEN_AT, player(), { outcome: 1, stake: 100, version: 0 }, newWallet('2027')), {
    ok: false,
    reason: 'closed'
  });
});

test('a player pick pays more the deeper inside its finish they place, the bonus priced into its odds', () => {
  const season = { events: 8, day2s: 5, topCuts: 1 };
  const chances = chancesOf(season, STUTTGART);
  const { day2 } = cardSizes(eventState(field));
  const open = (tier: 'day2' | 't128') =>
    openMarket(tier, `${tier}:a|DE`, [chances[tier], 1 - chances[tier]], { par: parOf(tier, chances, day2) });
  const picked = (market: Market) => {
    const quoted = quotePick(OPEN_AT, market, { outcome: 0, stake: 50, version: 0 }, newWallet('2027'));
    assert.ok(quoted.ok);
    return {
      id: 1,
      slug: 'stuttgart-2027',
      market: market.id,
      about: { kind: market.kind, names: ['A'] },
      ...quoted.filled,
      at: T
    };
  };
  const paid = (market: Market, place: number, line: number) =>
    pickPaid(settlePick(picked(market), { ...market, status: 'settled', result: 0, place, line }));
  // 70th pays more on a top 128 pick than on a day 2 pick.
  assert.ok(paid(open('t128'), 70, 128) > paid(open('day2'), 70, day2));
  // 1st pays about twice 127th.
  const ratio = paid(open('t128'), 1, 128) / paid(open('t128'), 127, 128);
  assert.ok(ratio > 1.9 && ratio <= 2, `${ratio}`);
  // Fair on average: a top 128 pick that makes it lands 1st-13th as often as the house expects the cut.
  const inside = chances.cut / chances.t128;
  const average = inside * finishBonus(7, 128) + (1 - inside) * finishBonus(71, 128);
  assert.ok(Math.abs(parOf('t128', chances, day2) - average) < 1e-9);
});

/** A market pick from a change, as a season keeps it. */
const kept = (market: Market, filled: Omit<Pick, 'id' | 'slug' | 'market' | 'about' | 'at'>): Pick => ({
  id: 1,
  slug: OPEN_AT.event.slug,
  market: market.id,
  about: aboutOf(market),
  ...filled,
  at: T
});

/** A first pick of 100 on a player, and the market after it. */
function pickedPlayer() {
  const market = player();
  const first = changeMarketPick(
    OPEN_AT,
    market,
    { outcome: 0, version: 0, stake: 100 },
    { balance: 1000, picks: null }
  );
  assert.ok(first.ok && first.filled);
  return { open: kept(market, first.filled), next: first.next };
}

test('a second pick on an outcome merges into the open one: both charges and both payouts in one pick', () => {
  const { open, next } = pickedPlayer();
  const added = quote(next.q, next.b, 0, 50)!;
  const second = changeMarketPick(
    OPEN_AT,
    next,
    { outcome: 0, version: 1, stake: 50 },
    { balance: 900, picks: null, open }
  );
  assert.ok(second.ok && second.filled);
  assert.equal(second.delta, added.charge);
  assert.equal(second.filled.charge, open.charge + added.charge);
  assert.equal(second.filled.payout, open.payout + added.payout);
  assert.equal(second.next.version, 2);
});

test('cancelling a market pick gives back its cost while its price holds or rises, less once it falls, never more', () => {
  const { open, next } = pickedPlayer();
  const cancel = (market: Market) =>
    changeMarketPick(
      OPEN_AT,
      market,
      { outcome: 0, version: market.version, stake: 0, total: true },
      { balance: 900, picks: null, open }
    );
  const held = cancel(next);
  assert.ok(held.ok);
  assert.equal(held.filled, null);
  assert.equal(held.delta, -open.charge);
  assert.ok(Math.abs(held.next.q[0] - player().q[0]) < 1e-9);
  const rose = cancel({ ...next, q: [next.q[0] + 20, next.q[1]] });
  assert.ok(rose.ok && rose.delta === -open.charge);
  const fell = cancel({ ...next, q: [next.q[0] - 20, next.q[1]] });
  assert.ok(fell.ok && -fell.delta < open.charge && -fell.delta > 0);
  // At a version it didn't see, it's refused, so it never sells at a price the player wasn't shown.
  const stale = { outcome: 0, version: 0, stake: 0, total: true };
  assert.deepEqual(changeMarketPick(OPEN_AT, next, stale, { balance: 900, picks: null, open }), {
    ok: false,
    reason: 'moved'
  });
});

test('a market pick from before the house last priced it, or any match pick, takes no merge or change', () => {
  const { open, next } = pickedPlayer();
  const wallet: Wallet = { ...newWallet('2027'), picks: [open] };
  assert.equal(openMarketPick(wallet, open.slug, next, 0), open);
  // Its shares left the price when the house repriced, so it can't sell them back.
  const repriced = { ...next, pricedAt: T + 1 };
  assert.equal(openMarketPick(wallet, open.slug, repriced, 0), undefined);
  assert.equal(openMarketPick(wallet, open.slug, { ...next, kind: 'match' }, 0), undefined);
  const cancel = { outcome: 0, version: 1, stake: 0, total: true };
  assert.deepEqual(changeMarketPick(OPEN_AT, repriced, cancel, { balance: 900, picks: null }), {
    ok: false,
    reason: 'closed'
  });
  // A total names a pick to change, so with none it's refused rather than opening one.
  assert.deepEqual(changeMarketPick(OPEN_AT, repriced, { ...cancel, stake: 50 }, { balance: 900, picks: null }), {
    ok: false,
    reason: 'closed'
  });
});

test('a market pick changed to a new total sells the open one back and buys the total', () => {
  const { open, next } = pickedPlayer();
  const changed = changeMarketPick(
    OPEN_AT,
    next,
    { outcome: 0, version: 1, stake: 60, total: true },
    { balance: 900, picks: null, open }
  );
  assert.ok(changed.ok && changed.filled);
  assert.deepEqual(changed.filled.shares, quote(player().q, player().b, 0, 60)!.shares);
  assert.equal(changed.delta, changed.filled.charge - open.charge);
});

test('a deck pick merges, changes and cancels at the stake given, and only while deck picks are open', () => {
  const on = { event: eventState(), now: T };
  const rare = deckInfo('Rare', 0.5);
  const placed = quoteDeck(on, rare, { tier: 'cut', stake: 100 }, newWallet('2027'));
  assert.ok(placed.ok);
  const open: DeckPick = { ...placed.pick, id: 1 };
  const wallet = { balance: 900, open };
  const merged = changeDeckPick(on, rare, { tier: 'cut', stake: 50 }, wallet);
  assert.ok(merged.ok && merged.pick?.stake === 150 && merged.delta === 50);
  const lowered = changeDeckPick(on, rare, { tier: 'cut', stake: 30, total: true }, wallet);
  assert.ok(lowered.ok && lowered.pick?.stake === 30 && lowered.delta === -70);
  // The whole wallet, the open pick's stake back in it, fits a new total.
  const all = changeDeckPick(on, rare, { tier: 'cut', stake: 1000, total: true }, wallet);
  assert.ok(all.ok && all.delta === 900);
  assert.deepEqual(changeDeckPick(on, rare, { tier: 'cut', stake: 0, total: true }, wallet), {
    ok: true,
    pick: null,
    delta: -100
  });
  // Only a total takes the stake down: an addition is whole points, at least 1.
  assert.deepEqual(changeDeckPick(on, rare, { tier: 'cut', stake: -100 }, wallet), { ok: false, reason: 'stake' });
  assert.deepEqual(changeDeckPick(on, rare, { tier: 'cut', stake: 0, total: true }, { balance: 900 }), {
    ok: false,
    reason: 'closed'
  });
  const paired = { event: at(1, false), now: T };
  assert.deepEqual(changeDeckPick(paired, rare, { tier: 'cut', stake: 0, total: true }, wallet), {
    ok: false,
    reason: 'closed'
  });
});

test('a card pick on its own count is its own outcome, and cancels only until round 1 starts', () => {
  const card = CARD_LIST.find(
    c => tierOf(c) === 'cut' && !isSafe(c, cardSizes(REPLAY_EVENT)) && exactMultiplier(c, 2) > 1
  )!;
  const on = { event: REPLAY_EVENT, now: 0 };
  const placed = quoteCard(on, card, { stake: 100, exact: 2 }, newWallet('2027'));
  assert.ok(placed.ok);
  const wallet: Wallet = { ...newWallet('2027'), cardPicks: [{ ...placed.pick, id: 1 }] };
  assert.equal(openCardPick(wallet, REPLAY_EVENT.slug, card.uid), undefined);
  const open = openCardPick(wallet, REPLAY_EVENT.slug, card.uid, 2);
  assert.ok(open);
  const cancel = { exact: 2, stake: 0, total: true };
  assert.deepEqual(changeCardPick(on, card, cancel, { balance: 900, open }), { ok: true, pick: null, delta: -100 });
  const started = { event: at(1, false), now: T + PAIRED_MS };
  assert.deepEqual(changeCardPick(started, card, cancel, { balance: 900, open }), { ok: false, reason: 'closed' });
});

test('a season record moves the price: steady day 2s pay less than a thin or a long losing record', () => {
  const steady = chancesOf({ events: 10, day2s: 9, topCuts: 2 }, STRUCTURE);
  const losing = chancesOf({ events: 10, day2s: 0, topCuts: 0 }, STRUCTURE);
  const thin = chancesOf({ events: 2, day2s: 0, topCuts: 0 }, STRUCTURE);
  assert.ok(steady.day2 > 2 * losing.day2, `${steady.day2} against ${losing.day2}`);
  assert.ok(steady.cut > 3 * losing.cut);
  assert.ok(steady.t128 > losing.t128 && steady.t128 < steady.day2);
  assert.ok(thin.day2 > losing.day2 && thin.day2 < steady.day2);
});

test('over many events, player pick openers match how often featured players make day 2, the top 128 and the cut', () => {
  const opened = { day2: 0, t128: 0, cut: 0 };
  const made = { day2: 0, t128: 0, cut: 0 };
  for (let seed = 1; seed <= 30; seed += 1) {
    const players = makePlayers(seed);
    const seasons = makeSeasons(seed, players);
    let event = newEvent(seed);
    while (event.phase !== 'done') {
      event = step(event, players);
    }
    // Day 2's final standings, cut to the top 128 and the cut of 13.
    const day2 = day2Field(players, event.swiss);
    const ranked = standings(day2, records(players, event.swiss));
    const finish = { day2: new Set(day2), t128: new Set(ranked.slice(0, 128)), cut: new Set(ranked.slice(0, 13)) };
    const featured = seasons
      .map((season, id) => ({ id, chances: chancesOf(season, STRUCTURE) }))
      .sort((x, y) => y.chances.cut - x.chances.cut || x.id - y.id)
      .slice(0, 24);
    for (const f of featured) {
      for (const tier of ['day2', 't128', 'cut'] as const) {
        opened[tier] += f.chances[tier];
        made[tier] += Number(finish[tier].has(f.id));
      }
    }
  }
  assert.ok(Math.abs(opened.day2 - made.day2) / made.day2 < 0.15, `day 2 ${opened.day2} against ${made.day2}`);
  assert.ok(Math.abs(opened.t128 - made.t128) / made.t128 < 0.15, `top 128 ${opened.t128} against ${made.t128}`);
  assert.ok(Math.abs(opened.cut - made.cut) / made.cut < 0.35, `cut ${opened.cut} against ${made.cut}`);
});

test('a day 2 pick refuses an exact count, which only top cut picks take', () => {
  const rare = CARD_LIST.find(c => tierOf(c) === 'day2');
  const quoted = quoteCard({ event: REPLAY_EVENT, now: T }, rare, { stake: 20, exact: 2 }, newWallet('2027'));
  assert.deepEqual(quoted, { ok: false, reason: 'stake' });
});

test("an exact-count parlay isn't a safe pick", () => {
  const sizes = cardSizes(REPLAY_EVENT);
  const card = CARD_LIST.find(c => tierOf(c) === 'cut' && isSafe(c, sizes) && exactMultiplier(c, 4) > 1);
  const quoted = quoteCard({ event: REPLAY_EVENT, now: T }, card, { stake: 40, exact: 4 }, newWallet('2027'));
  assert.ok(quoted.ok);
  assert.equal(quoted.pick.safe, false);
});

test("a count the slip doesn't offer is refused, since a ×1 parlay adds no risk", () => {
  const sizes = cardSizes(REPLAY_EVENT);
  const safe = CARD_LIST.find(c => tierOf(c) === 'cut' && isSafe(c, sizes))!;
  const at = { event: REPLAY_EVENT, now: T };
  // A card lists run once, as an ACE SPEC is: one copy multiplies by ×1, and no other count is seen.
  const single = { ...safe, copies: [1, 0, 0, 0] };
  assert.equal(exactMultiplier(single, 1), 1);
  assert.deepEqual(quoteCard(at, single, { stake: 1000, exact: 1 }, newWallet('2027')), { ok: false, reason: 'stake' });
  // A count the slip does offer still fills.
  const mostlyOne = { ...safe, copies: [0.95, 0.05, 0, 0] };
  assert.ok(quoteCard(at, mostlyOne, { stake: 40, exact: 2 }, newWallet('2027')).ok);
});

test("players' decks show from day 2's second round pairing, never before", () => {
  // 2,500 Masters play eight rounds on day 1, so day 2's second round is round 10.
  assert.equal(decksShown(null), false);
  assert.equal(decksShown({ round: 0, field: 0 }), false);
  assert.equal(decksShown({ round: 9, field: 2500 }), false);
  assert.equal(decksShown({ round: 10, field: 2500 }), true);
});

test("a payout shows as the bookmakers' fractional odds it pays at least, profit to stake", () => {
  assert.deepEqual([4.2, 1.1, 1.02, 1.43, 2, 250].map(fractionalOdds), [
    [3, 1],
    [1, 10],
    [1, 50],
    [2, 5],
    [1, 1],
    [200, 1]
  ]);
});
