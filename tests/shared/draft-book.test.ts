import assert from 'node:assert/strict';
import test from 'node:test';

import {
  cardGate,
  DECK_ID,
  deckMarket,
  gate,
  HOUSE_AT_MOST,
  houseOffered,
  type Market,
  newWallet,
  openMarket,
  quoteCard,
  quotePick,
  riding,
  settledNet,
  settlePick,
  settleWallet,
  START_BALANCE,
  type Wallet
} from '../../shared/draft/book.ts';
import { tierOf } from '../../shared/draft/cards.ts';
import { chancesOf } from '../../shared/draft/chances.ts';
import { PAIRED_MS } from '../../shared/draft/event.ts';
import { prices } from '../../shared/draft/lmsr.ts';
import { cardOpeningStake, openingStake, quickStakes } from '../../src/pages/draft/view.ts';
import { cutPlayers, newEvent, step } from '../__utils__/draft/event.ts';
import { makeSeasons } from '../__utils__/draft/season.ts';
import { BOOK, CARD_LIST, day2Field, makePlayers, STRUCTURE } from '../__utils__/draft/sim.ts';
import { eventState, REPLAY_EVENT } from '../__utils__/draft/state.ts';

const T = Date.parse('2026-11-28T09:00:00Z');
const deck = () => deckMarket(BOOK);
const field = { field: 2698 };
/** Round `round` posted at T, with its results in or not. */
const at = (round: number, complete: boolean) => eventState({ ...field, round, complete, postedAt: T });
const player = (overrides: Partial<Market> = {}) =>
  openMarket('player', 'player:a|DE', [0.2, 0.8], { names: ['A'], keys: ['a|DE'], ...overrides });

test('deck picks stay open through round 3, rounds included, and close when its results post', () => {
  assert.equal(gate(eventState(), deck(), T).open, true);
  assert.equal(gate(at(3, false), deck(), T + PAIRED_MS * 2).open, true);
  assert.deepEqual(gate(at(3, true), deck(), T), { open: false, note: 'Closed after round 3' });
});

test('player picks are open between rounds and overnight, and shut during play', () => {
  assert.equal(gate(at(1, false), player(), T).open, false);
  assert.equal(gate(at(1, false), player(), T).note, 'Reopens when round 1 finishes');
  assert.equal(gate(at(1, true), player(), T).open, true);
  assert.equal(gate(at(8, true), player(), T).open, true);
});

test('top 8 picks stay open between day 2 rounds until the cut; day 2 picks close when day 2 pairs', () => {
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
  const market = deck();
  const quoted = quotePick({ event: eventState(), now: T }, market, { outcome: 0, stake: 100, version: 0 }, 1000);
  assert.ok(quoted.ok);
  assert.ok(quoted.filled.charge <= 100);
  assert.ok(prices(quoted.next.q, market.b)[0] > prices(market.q, market.b)[0]);
  assert.equal(quoted.next.version, 1);
  const stale = quotePick({ event: eventState(), now: T }, quoted.next, { outcome: 0, stake: 100, version: 0 }, 1000);
  assert.deepEqual(stale, { ok: false, reason: 'moved' });
});

test('a 1,000-point pick on any deck at its opening price moves it at most 10 points', () => {
  const market = deck();
  market.names.forEach((name, outcome) => {
    const order = { outcome, stake: START_BALANCE, version: 0 };
    const quoted = quotePick({ event: eventState(), now: T }, market, order, START_BALANCE);
    assert.ok(quoted.ok, name);
    const moved = prices(quoted.next.q, market.b)[outcome] - prices(market.q, market.b)[outcome];
    assert.ok(moved <= 0.1, `${name} moved ${moved}`);
  });
});

test('a pick the wallet cannot cover is refused', () => {
  const quoted = quotePick({ event: eventState(), now: T }, deck(), { outcome: 0, stake: 100, version: 0 }, 50);
  assert.deepEqual(quoted, { ok: false, reason: 'funds' });
});

test('a pick on a market that has closed is refused', () => {
  const quoted = quotePick({ event: at(3, true), now: T }, deck(), { outcome: 0, stake: 100, version: 0 }, 1000);
  assert.deepEqual(quoted, { ok: false, reason: 'closed' });
});

test('the house offer shows at 200 points or less, once an event, while deck picks are open', () => {
  const broke: Wallet = { ...newWallet('2027'), balance: HOUSE_AT_MOST };
  assert.equal(houseOffered(broke, eventState(), deck(), T), true);
  assert.equal(houseOffered({ ...broke, balance: HOUSE_AT_MOST + 1 }, eventState(), deck(), T), false);
  const taken = { ...broke, house: [{ slug: 'stuttgart-2027', card: 'MEG 114' }] };
  assert.equal(houseOffered(taken, eventState(), deck(), T), false);
  assert.equal(houseOffered(broke, at(3, true), deck(), T), false);
});

test('a new season starts at the opening balance', () => {
  assert.equal(newWallet('2027').balance, START_BALANCE);
});

test('a settled market pays its winners, refunds a void, and the wallet adds up', () => {
  const market = { ...deck(), status: 'settled' as const, result: 0 };
  let wallet = newWallet('2027');
  for (const outcome of [0, 1]) {
    const quoted = quotePick({ event: eventState(), now: T }, deck(), { outcome, stake: 100, version: 0 }, 1000);
    assert.ok(quoted.ok);
    const pick = {
      id: outcome + 1,
      slug: 'stuttgart-2027',
      market: DECK_ID,
      about: { kind: 'deck' as const, names: [] },
      ...quoted.filled,
      at: T
    };
    wallet = { ...wallet, balance: wallet.balance - pick.charge, picks: [...wallet.picks, pick] };
  }
  assert.equal(riding(wallet), wallet.picks[0].charge + wallet.picks[1].charge);
  const settled = settleWallet(wallet, new Map([[`stuttgart-2027:${DECK_ID}`, market]]), new Map());
  assert.deepEqual(
    settled.picks.map(p => p.result),
    ['won', 'lost']
  );
  assert.equal(settled.balance, wallet.balance + wallet.picks[0].payout);
  assert.equal(settledNet(settled), settled.balance - START_BALANCE);
  assert.equal(settlePick(wallet.picks[0], { ...market, status: 'void' }).result, 'refunded');
});

test('quick stakes are 5%, 10% and 25% of the wallet, rounded to 5 under 100 and 10 from there', () => {
  assert.deepEqual(quickStakes(1000), [50, 100, 250]);
  assert.deepEqual(quickStakes(40), [5, 10]);
  assert.deepEqual(quickStakes(0), []);
  assert.deepEqual(quickStakes(1000, 60), [50, 60]);
});

test('a new pick opens at the 10% quick stake, never the whole wallet', () => {
  assert.equal(openingStake(1000), 100);
  assert.equal(openingStake(30), 5);
  assert.equal(openingStake(1000, 40), 40);
});

test('a card pick opens on a stake a hit gains on, where the wallet and the safe room allow it', () => {
  // A ×1.02 hit gains only from 50 points.
  assert.equal(cardOpeningStake(200, Infinity, 1.02), 50);
  assert.equal(cardOpeningStake(1000, Infinity, 1.02), 100);
  assert.equal(cardOpeningStake(40, Infinity, 1.02), 5);
  assert.equal(cardOpeningStake(1000, 30, 1.02), 30);
});

test('a season record moves the price: steady day 2s pay less than a thin or a long losing record', () => {
  const steady = chancesOf({ events: 10, day2s: 9, topCuts: 2 }, STRUCTURE);
  const losing = chancesOf({ events: 10, day2s: 0, topCuts: 0 }, STRUCTURE);
  const thin = chancesOf({ events: 2, day2s: 0, topCuts: 0 }, STRUCTURE);
  assert.ok(steady.day2 > 2 * losing.day2, `${steady.day2} against ${losing.day2}`);
  assert.ok(steady.top8 > 3 * losing.top8);
  assert.ok(thin.day2 > losing.day2 && thin.day2 < steady.day2);
});

test('over many events, player pick openers match how often featured players make day 2 and the top 8', () => {
  const opened = { top8: 0, day2: 0 };
  const made = { top8: 0, day2: 0 };
  for (let seed = 1; seed <= 30; seed += 1) {
    const players = makePlayers(seed);
    const seasons = makeSeasons(seed, players);
    let event = newEvent(seed);
    while (event.phase !== 'done') {
      event = step(event, players);
    }
    const cut = new Set(cutPlayers(event));
    const day2 = new Set(day2Field(players, event.swiss));
    const featured = seasons
      .map((season, id) => ({ id, chances: chancesOf(season, STRUCTURE) }))
      .sort((x, y) => y.chances.top8 - x.chances.top8 || x.id - y.id)
      .slice(0, 24);
    for (const f of featured) {
      opened.top8 += f.chances.top8;
      opened.day2 += f.chances.day2;
      made.top8 += Number(cut.has(f.id));
      made.day2 += Number(day2.has(f.id));
    }
  }
  assert.ok(Math.abs(opened.day2 - made.day2) / made.day2 < 0.15, `day 2 ${opened.day2} against ${made.day2}`);
  assert.ok(Math.abs(opened.top8 - made.top8) / made.top8 < 0.35, `top 8 ${opened.top8} against ${made.top8}`);
});

test('a day 2 pick ignores the exact-count parlay, which only top cut picks take', () => {
  const rare = CARD_LIST.find(c => tierOf(c) === 'day2');
  const quoted = quoteCard({ event: REPLAY_EVENT, now: T }, rare, { stake: 20, exact: 2 }, newWallet('2027'));
  assert.ok(quoted.ok);
  assert.equal(quoted.pick.exact, undefined);
});
