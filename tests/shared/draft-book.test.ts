import assert from 'node:assert/strict';
import test from 'node:test';

import { prices } from '../../shared/draft/lmsr.ts';
import {
  advance,
  type Book,
  claimHouse,
  day2Markets,
  DECK_ID,
  gate,
  HOUSE_AT_MOST,
  houseOffered,
  type Market,
  marketById,
  matchMarkets,
  newBook,
  place,
  placeCard,
  playerMarkets,
  playersOf,
  riding,
  seasonsOf,
  START_BALANCE
} from '../../src/pages/draft/book.ts';
import { cutPlayers, resultsIn, swissRound } from '../../src/pages/draft/event.ts';
import { CARD_LIST, tierOf } from '../../src/pages/draft/cards.ts';
import { chancesOf, weigh, winChance } from '../../src/pages/draft/chances.ts';
import { DAY1_ROUNDS, DAY2_POINTS, day2Field, points, records } from '../../src/pages/draft/sim.ts';
import { cardOpeningStake, openingStake, quickStakes } from '../../src/pages/draft/view.ts';

const deck = (book: Book) => marketById(book, DECK_ID)!;
const isOpen = (book: Book, m: Market) => gate(book, marketById(book, m.id)!).open;

function until(book: Book, done: (b: Book) => boolean): Book {
  let next = book;
  for (let i = 0; i < 120 && !done(next); i += 1) {
    next = advance(next);
  }
  return next;
}

test('a fresh event opens the deck and player markets', () => {
  const book = newBook(7);
  assert.equal(playerMarkets(book).length, 24);
  assert.equal(matchMarkets(book).length, 0);
  assert.ok(book.markets.every(m => gate(book, m).open));
});

test('deck picks stay open through round 3, rounds included, and close when its results post', () => {
  const book = newBook(7);
  const r3playing = until(book, b => swissRound(b.event) === 3 && b.event.phase === 'playing');
  assert.equal(gate(r3playing, deck(r3playing)).open, true);
  const r3done = advance(r3playing);
  assert.equal(resultsIn(r3done.event), 3);
  assert.equal(gate(r3done, deck(r3done)).open, false);
});

test('player picks are open between rounds and overnight, shut during play, and close when day 2 pairs', () => {
  const book = newBook(7);
  const field = new Set(day2Field(playersOf(book), until(book, b => b.event.phase === 'overnight').event.swiss));
  const m = playerMarkets(book).find(x => field.has(x.subject))!;
  const playing = until(book, b => b.event.phase === 'playing');
  assert.equal(isOpen(playing, m), false);
  const night = until(playing, b => b.event.phase === 'overnight');
  assert.equal(swissRound(night.event), DAY1_ROUNDS);
  assert.equal(isOpen(night, m), true);
  const day2 = advance(night);
  assert.equal(swissRound(day2.event), DAY1_ROUNDS + 1);
  assert.equal(isOpen(day2, m), false);
});

test('match picks open when a round pairs, close when it starts, and settle when it finishes', () => {
  const paired = advance(newBook(7));
  assert.equal(paired.event.phase, 'paired');
  const matches = matchMarkets(paired);
  assert.equal(matches.length, 4);
  assert.ok(matches.every(m => isOpen(paired, m)));
  const placed = place(paired, { market: matches[0].id, outcome: 0, stake: 100, version: matches[0].version });
  assert.ok(placed.ok);
  const started = advance(placed.book);
  assert.ok(matches.every(m => !isOpen(started, m)));
  const finished = advance(started);
  assert.ok(matches.every(m => marketById(finished, m.id)!.status !== 'open'));
  assert.equal(riding(finished), 0);
});

test("match picks open from the players' records, never their hidden strength", () => {
  const book = until(newBook(7), b => b.event.phase === 'paired' && resultsIn(b.event) === 2);
  const recs = records(playersOf(book), book.event.swiss);
  const guess = (id: number) => weigh(seasonsOf(book)[id], { points: points(recs[id]), played: 2 });
  const matches = matchMarkets(book).filter(m => gate(book, m).open);
  assert.equal(matches.length, 4);
  for (const m of matches) {
    const [first, second] = m.seats ?? [0, 0];
    const chance = Math.max(0.1, Math.min(0.9, winChance(guess(first), guess(second))));
    assert.ok(Math.abs(prices(m.q, m.b)[0] - chance) < 1e-9);
  }
});

test('a pick charges the quote and moves the price; a stale quote is refused', () => {
  const book = newBook(7);
  const placed = place(book, { market: DECK_ID, outcome: 0, stake: 100, version: 0 });
  assert.ok(placed.ok);
  assert.equal(placed.book.balance, START_BALANCE - placed.pick.charge);
  assert.equal(deck(placed.book).version, 1);
  const stale = place(placed.book, { market: DECK_ID, outcome: 0, stake: 100, version: 0 });
  assert.equal(!stale.ok && stale.reason, 'moved');
});

test('a pick the wallet cannot cover changes nothing', () => {
  const result = place({ ...newBook(7), balance: 10 }, { market: DECK_ID, outcome: 0, stake: 100, version: 0 });
  assert.equal(!result.ok && result.reason, 'funds');
});

test('every market settles by the end, and the balance adds up', () => {
  const book = newBook(11);
  const a = place(book, { market: DECK_ID, outcome: 0, stake: 100, version: 0 });
  assert.ok(a.ok);
  const b = placeCard(a.book, { card: 0, stake: 50 });
  assert.ok(b.ok);
  const done = until(b.book, x => x.event.phase === 'done');
  assert.ok(done.markets.every(m => m.status !== 'open'));
  assert.ok(done.cardPicks.every(p => p.result));
  assert.equal(riding(done), 0);
  const won =
    done.picks.reduce((sum, p) => sum + (p.result === 'won' ? p.payout : 0), 0) +
    done.cardPicks.reduce((sum, p) => sum + (p.paid ?? 0), 0);
  const spent = done.picks.reduce((sum, p) => sum + p.charge, 0) + done.cardPicks.reduce((sum, p) => sum + p.stake, 0);
  assert.equal(done.balance, START_BALANCE - spent + won);
});

test('player markets settle when the top 8 pairs', () => {
  const cut = until(newBook(7), b => b.event.cut.length > 0);
  assert.ok(playerMarkets(cut).every(m => m.status === 'settled'));
});

test('the house offer appears only when nearly out, once, and pays after the lists', () => {
  const broke = { ...newBook(7), balance: 20 };
  assert.equal(houseOffered(newBook(7)), false);
  assert.equal(houseOffered(broke), true);
  const claimed = claimHouse(broke);
  assert.equal(houseOffered(claimed), false);
  const done = until(claimed, b => b.event.phase === 'done');
  assert.ok(done.house.result);
  assert.equal(done.balance, 20 + (done.house.result === 'won' ? 200 : 0));
});

test('a new event carries the season balance, so a broke season gets the house offer before round 1', () => {
  const placed = place(newBook(5), { market: DECK_ID, outcome: 10, stake: START_BALANCE, version: 0 });
  assert.ok(placed.ok);
  assert.equal(houseOffered(placed.book), false);
  const done = until(placed.book, b => b.event.phase === 'done');
  const next = newBook(6, done.balance);
  assert.equal(next.balance, done.balance);
  assert.equal(houseOffered(next), done.balance <= HOUSE_AT_MOST);
});

test('the same seed replays the same event', () => {
  const a = until(newBook(3), b => b.event.phase === 'done');
  const b = until(newBook(3), x => x.event.phase === 'done');
  assert.deepEqual(a.event, b.event);
});

test('top 8 rounds get a match pick window too, and settle', () => {
  const cut = until(newBook(7), b => b.event.cut.length > 0);
  assert.equal(cut.event.phase, 'paired');
  const tables = matchMarkets(cut);
  assert.equal(tables.length, 4);
  assert.ok(tables.every(m => isOpen(cut, m)));
  const done = until(cut, b => b.event.phase === 'done');
  assert.ok(done.markets.every(m => m.status !== 'open'));
});

test('prices hold still on steps that post no results', () => {
  const afterRound1 = until(newBook(7), b => resultsIn(b.event) === 1);
  const paired = advance(afterRound1);
  const started = advance(paired);
  assert.equal(started.event.phase, 'playing');
  assert.equal(deck(started).version, deck(afterRound1).version);
});

test('no player market stays open for a player who can no longer make day 2', () => {
  const night = until(newBook(997), b => b.event.phase === 'overnight');
  const field = new Set(day2Field(playersOf(night), night.event.swiss));
  const stuck = playerMarkets(night).filter(m => m.status === 'open' && !field.has(m.subject));
  assert.deepEqual(stuck, []);
  assert.ok(playerMarkets(night).some(m => m.status === 'settled' && m.result === 1));
});

test('an order quoted in an earlier event is refused in a later one', () => {
  const later = newBook(8);
  const result = place(later, { market: DECK_ID, outcome: 0, stake: 100, version: 0, event: 7 });
  assert.equal(!result.ok && result.reason, 'closed');
  assert.equal(place(later, { market: DECK_ID, outcome: 0, stake: 100, version: 0, event: 8 }).ok, true);
});

test('card picks close when round 1 starts, need the stake, and stay in their event', () => {
  const book = newBook(7);
  assert.equal(placeCard({ ...book, balance: 10 }, { card: 0, stake: 50 }).ok, false);
  assert.equal(placeCard(book, { card: 0, stake: 50, event: 99 }).ok, false);
  const paired = advance(book);
  assert.equal(placeCard(paired, { card: 0, stake: 50 }).ok, true);
  const late = placeCard(advance(paired), { card: 0, stake: 50 });
  assert.equal(!late.ok && late.reason, 'closed');
});

test('the house offer shows at 200 points or less', () => {
  assert.equal(houseOffered({ ...newBook(7), balance: 200 }), true);
  assert.equal(houseOffered({ ...newBook(7), balance: 201 }), false);
});

test('quick stakes are 5%, 10% and 25% of the wallet, rounded to 5 under 100 and 10 from there', () => {
  assert.deepEqual(quickStakes(1000), [50, 100, 250]);
  assert.deepEqual(quickStakes(300), [15, 30, 75]);
  assert.deepEqual(quickStakes(1500), [75, 150, 380]);
  assert.deepEqual(quickStakes(40), [5, 10]);
  assert.deepEqual(quickStakes(0), []);
  assert.deepEqual(quickStakes(1000, 60), [50, 60]);
  assert.deepEqual(quickStakes(1000, 0), []);
});

test('a new pick opens at the 10% quick stake, never the whole wallet', () => {
  assert.equal(openingStake(1000), 100);
  assert.equal(openingStake(66), 5);
  assert.equal(openingStake(1500), 150);
  assert.equal(openingStake(1000, 60), 60);
});

test('a card pick opens on a stake a hit gains on, where the wallet and the safe room allow it', () => {
  // A ×1.02 hit gains only from 50 points.
  assert.equal(cardOpeningStake(200, Infinity, 1.02), 50);
  assert.equal(cardOpeningStake(1000, Infinity, 1.02), 100);
  assert.equal(cardOpeningStake(40, Infinity, 1.02), 5);
  assert.equal(cardOpeningStake(1000, 30, 1.02), 30);
});

test('a season record moves the price: steady day 2s pay less than a thin or losing record', () => {
  const steady = chancesOf({ events: 10, wins: 60, losses: 20, day2s: 9, topCuts: 2 });
  const losing = chancesOf({ events: 10, wins: 28, losses: 42, day2s: 0, topCuts: 0 });
  const thin = chancesOf({ events: 2, wins: 8, losses: 6, day2s: 0, topCuts: 0 });
  assert.ok(steady.day2 > 2 * losing.day2, `${steady.day2} against ${losing.day2}`);
  assert.ok(steady.top8 > 3 * losing.top8);
  assert.ok(thin.day2 > losing.day2 && thin.day2 < steady.day2);
});

test('every featured player has a day 2 pick that settles as soon as they are in or out', () => {
  const book = newBook(7);
  assert.deepEqual(
    day2Markets(book).map(m => m.subject),
    playerMarkets(book).map(m => m.subject)
  );
  let next = book;
  while (resultsIn(next.event) < DAY1_ROUNDS) {
    next = advance(next);
    const recs = records(playersOf(next), next.event.swiss);
    for (const m of day2Markets(next)) {
      const pts = points(recs[m.subject]);
      const reach = pts + 3 * (DAY1_ROUNDS - resultsIn(next.event));
      if (pts >= DAY2_POINTS || reach < DAY2_POINTS) {
        assert.equal(m.result, pts >= DAY2_POINTS ? 0 : 1);
      }
    }
  }
  assert.ok(day2Markets(next).every(m => m.status === 'settled'));
});

test('when results post, the house moves each open player pick to its fair price before picks reopen', () => {
  const after = until(newBook(7), b => resultsIn(b.event) === 2);
  const recs = records(playersOf(after), after.event.swiss);
  const open = [...playerMarkets(after), ...day2Markets(after)].filter(m => gate(after, m).open);
  assert.ok(open.length > 0);
  for (const m of open) {
    const fair = chancesOf(seasonsOf(after)[m.subject], { points: points(recs[m.subject]), played: 2 });
    const chance = m.kind === 'player' ? fair.top8 : fair.day2;
    assert.ok(Math.abs(prices(m.q, m.b)[0] - Math.max(0.03, Math.min(0.97, chance))) < 1e-9);
  }
});

test('over many events, player pick openers match how often featured players make day 2 and the top 8', () => {
  const opened = { player: 0, day2: 0 };
  const made = { player: 0, day2: 0 };
  for (let seed = 1; seed <= 30; seed += 1) {
    const book = newBook(seed);
    const done = until(book, b => b.event.phase === 'done');
    const cut = new Set(cutPlayers(done.event));
    const day2 = new Set(day2Field(playersOf(done), done.event.swiss));
    for (const m of [...playerMarkets(book), ...day2Markets(book)]) {
      const kind = m.kind === 'player' ? 'player' : 'day2';
      opened[kind] += prices(m.q, m.b)[0];
      made[kind] += Number((kind === 'player' ? cut : day2).has(m.subject));
    }
  }
  assert.ok(Math.abs(opened.day2 - made.day2) / made.day2 < 0.15, `day 2 ${opened.day2} against ${made.day2}`);
  assert.ok(
    Math.abs(opened.player - made.player) / made.player < 0.35,
    `top 8 ${opened.player} against ${made.player}`
  );
});

test('a day 2 pick ignores the exact-count parlay, which only top cut picks take', () => {
  const rare = CARD_LIST.findIndex(c => tierOf(c) === 'day2');
  const placed = placeCard(newBook(7), { card: rare, stake: 20, exact: 2 });
  assert.ok(placed.ok);
  assert.equal(placed.pick.exact, undefined);
});
