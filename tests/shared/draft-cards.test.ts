import assert from 'node:assert/strict';
import test from 'node:test';

import { prices } from '../../shared/draft/lmsr.ts';
import { advance, cardRoom, cardSizes, DECK_ID, marketById, newBook, placeCard } from '../../src/pages/draft/book.ts';
import {
  atLeast,
  CARD_LIST,
  cardOdds,
  exactMultiplier,
  isSafe,
  maxMultiplier,
  MULTIPLIER_CAP,
  payoutMultiplier,
  SAFE_PAYS,
  tierOf
} from '../../src/pages/draft/cards.ts';
import { DECK_SHARES, makePlayers } from '../../src/pages/draft/sim.ts';

const find = (name: string, set?: string) => CARD_LIST.find(c => c.name === name && (!set || c.set === set))!;
const sizes = { cut: 8, day2: 92 };
/** São Paulo's inputs when picks opened, in DECKS order: online shares, and the average of the last two majors. */
const ONLINE = [0.1136, 0.0379, 0.0637, 0.0539, 0.0402, 0.029, 0.0446, 0.1029, 0.0301, 0.0288, 0.0385];
const MAJORS = [0.2373, 0.0745, 0.0709, 0.0324, 0.0633, 0.0188, 0.0662, 0, 0.06, 0.0276, 0.0302];
const rateAt = (card: (typeof CARD_LIST)[number], mix: number[]) =>
  mix.reduce((sum, share, deck) => sum + share * card.decks[deck], (1 - mix.reduce((a, b) => a + b)) * card.other);

test('the binomial tail matches a hand count', () => {
  assert.equal(atLeast(8, 0, 1), 0);
  assert.ok(Math.abs(atLeast(2, 0.5, 1) - 0.75) < 1e-12);
  assert.ok(Math.abs(atLeast(3, 0.5, 2) - 0.5) < 1e-12);
});

test('basic energy is not a card pick; special energy is', () => {
  assert.equal(
    CARD_LIST.some(c => c.name === 'Lightning Energy'),
    false
  );
  assert.ok(find('Neo Upper Energy'));
});

test("a card's off-deck rate stays a share where the six-major residual lands just over 1", () => {
  assert.ok(CARD_LIST.every(c => c.other >= 0 && c.other <= 1));
  assert.equal(find('Poké Pad').other, 1);
  assert.equal(find('Night Stretcher').other, 1);
});

test('cards expected in 1% of lists or more are top cut picks; rarer ones are day 2 picks', () => {
  assert.equal(tierOf(find("Boss's Orders")), 'cut');
  assert.equal(tierOf(find('Psyduck', 'ASC')), 'cut');
  assert.equal(tierOf(find('Mega Absol ex')), 'day2');
  assert.equal(tierOf(find('Archaludon ex', 'SSP')), 'day2');
});

test('the deck mix is 0.4 of online play and 0.6 of the last two majors, rescaled together', () => {
  const blend = ONLINE.map((online, deck) => 0.4 * online + 0.6 * MAJORS[deck]);
  const scale = DECK_SHARES[0] / blend[0];
  DECK_SHARES.forEach((share, deck) =>
    assert.ok(Math.abs(share - scale * blend[deck]) < 0.0005, `deck ${deck}: ${share}, blend ${scale * blend[deck]}`)
  );
});

test("a new set's deck lifts its cards: Iron Thorns ex is priced above what the last two majors alone give", () => {
  const thorns = find('Iron Thorns ex');
  assert.ok(thorns.rate > rateAt(thorns, MAJORS), `${thorns.rate} against ${rateAt(thorns, MAJORS)}`);
});

test('Psyduck in five of eight pays ten times a plain hit, and its most is every leg landing', () => {
  const psyduck = find('Psyduck', 'ASC');
  const { hit } = cardOdds(psyduck, sizes);
  assert.ok(hit > 1);
  assert.ok(payoutMultiplier(psyduck, sizes, { decks: 5, placement: 'cut', copies: 1 }) > 10 * hit);
  assert.ok(
    maxMultiplier(psyduck, sizes) >= payoutMultiplier(psyduck, sizes, { decks: 8, placement: 'win', copies: 1 })
  );
});

test('card odds are fair: the hit pays back its share of the stake on average, with no house cut', () => {
  const psyduck = find('Psyduck', 'ASC');
  const back = cardOdds(psyduck, sizes).hit * atLeast(sizes.cut, psyduck.rate, 1);
  assert.ok(Math.abs(back - 0.85) < 1e-9, `the hit pays back ${back} of its 0.85`);
});

test('a rare card turning up in day 2 pays more than a likelier one', () => {
  assert.ok(cardOdds(find('Archaludon ex', 'SSP'), sizes).hit > cardOdds(find('Mega Absol ex'), sizes).hit);
});

test('a miss or a wrong parlay pays nothing; bonuses add to the hit and the total is capped', () => {
  const psyduck = find('Psyduck', 'ASC');
  const posted = cardOdds(psyduck, sizes);
  assert.equal(payoutMultiplier(psyduck, sizes, { decks: 0, placement: 'cut', copies: 0 }), 0);
  assert.equal(payoutMultiplier(psyduck, sizes, { decks: 1, placement: 'cut', copies: 1 }, 2), 0);
  assert.equal(payoutMultiplier(psyduck, sizes, { decks: 1, placement: 'cut', copies: 1 }), posted.hit);
  const won = payoutMultiplier(psyduck, sizes, { decks: 2, placement: 'win', copies: 1 });
  const finish = posted.finish.reduce((sum, leg) => sum + leg.x, 0);
  assert.ok(Math.abs(won - (posted.hit + posted.decks[0].x + finish)) < 1e-9);
  const rare = find('Archaludon ex', 'SSP');
  assert.equal(payoutMultiplier(rare, sizes, { decks: 4, placement: 'topcut', copies: 1 }), MULTIPLIER_CAP);
  const stretcher = find('Night Stretcher');
  const plain = payoutMultiplier(stretcher, sizes, { decks: 1, placement: 'cut', copies: 3 });
  const parlay = payoutMultiplier(stretcher, sizes, { decks: 1, placement: 'cut', copies: 3 }, 3);
  assert.ok(Math.abs(parlay - plain * exactMultiplier(stretcher, 3)) < 1e-9);
  assert.equal(exactMultiplier(psyduck, 2), 0);
});

test('over many events, no tier of card picks pays back more than was staked', () => {
  const returned = { cut: 0, day2: 0 };
  const staked = { cut: 0, day2: 0 };
  for (let seed = 1; seed <= 12; seed += 1) {
    let book = newBook(seed, 10_000_000);
    for (const card of CARD_LIST.keys()) {
      // Safe picks share one limit an event, so only the first gets the full 100.
      const stake = Math.min(100, cardRoom(book, card));
      if (stake === 0) {
        continue;
      }
      const placed = placeCard(book, { card, stake });
      assert.ok(placed.ok);
      ({ book } = placed);
    }
    while (book.event.phase !== 'done') {
      book = advance(book);
    }
    for (const pick of book.cardPicks) {
      const tier = tierOf(CARD_LIST[pick.card]);
      returned[tier] += pick.paid ?? 0;
      staked[tier] += pick.stake;
    }
  }
  assert.ok(returned.cut / staked.cut <= 1, `top cut returns ${returned.cut / staked.cut}`);
  assert.ok(returned.day2 / staked.day2 <= 1, `day 2 returns ${returned.day2 / staked.day2}`);
});

test('a card nearly sure to make the cut is a safe pick: a small flat profit on a limited stake', () => {
  const boss = find("Boss's Orders");
  assert.equal(isSafe(boss, sizes), true);
  assert.equal(isSafe(find('Psyduck', 'ASC'), sizes), false);
  assert.equal(payoutMultiplier(boss, sizes, { decks: 8, placement: 'win', copies: 1 }), SAFE_PAYS);
  const card = CARD_LIST.indexOf(boss);
  const book = newBook(7);
  assert.equal(cardRoom(book, card), 100);
  const first = placeCard(book, { card, stake: 60 });
  assert.ok(first.ok);
  assert.equal(cardRoom(first.book, card), 40);
  const over = placeCard(first.book, { card, stake: 41 });
  assert.equal(over.ok, false);
  assert.equal(cardRoom(book, CARD_LIST.indexOf(find('Psyduck', 'ASC'))), Infinity);
});

test('the safe limit is for the event, shared by every safe pick', () => {
  const [boss, other] = CARD_LIST.flatMap((card, index) => (isSafe(card, sizes) ? [index] : []));
  const first = placeCard(newBook(7), { card: boss, stake: 60 });
  assert.ok(first.ok);
  assert.equal(cardRoom(first.book, other), 40);
  assert.equal(placeCard(first.book, { card: other, stake: 41 }).ok, false);
  const second = placeCard(first.book, { card: other, stake: 40 });
  assert.ok(second.ok);
  assert.equal(cardRoom(second.book, boss), 0);
});

test('where the hit floor lifts the hit, the pick has no bonus legs', () => {
  const floored = CARD_LIST.filter(card => !isSafe(card, sizes) && cardOdds(card, sizes).hit === 1.02);
  assert.ok(floored.length > 0);
  for (const card of floored) {
    const posted = cardOdds(card, sizes);
    assert.deepEqual([posted.decks, posted.finish], [[], []], `${card.name} ${card.set}`);
  }
});

test('a card pick whose least payout rounds down to its stake is refused', () => {
  const book = newBook(7);
  const sized = cardSizes(book);
  const floored = CARD_LIST.findIndex(card => !isSafe(card, sized) && cardOdds(card, sized).hit === 1.02);
  const safe = CARD_LIST.findIndex(card => isSafe(card, sized));
  assert.equal(placeCard(book, { card: floored, stake: 49 }).ok, false);
  assert.ok(placeCard(book, { card: floored, stake: 50 }).ok);
  assert.equal(placeCard(book, { card: safe, stake: 9 }).ok, false);
  assert.ok(placeCard(book, { card: safe, stake: 10 }).ok);
});

test('an exact count prices at least as common as 5% of lists, so the parlay multiplies by ×20 at most', () => {
  const stretcher = find('Night Stretcher');
  assert.ok(stretcher.copies[3] < 0.05);
  assert.equal(exactMultiplier(stretcher, 4), 20);
  for (const card of CARD_LIST) {
    for (const copies of [1, 2, 3, 4]) {
      assert.ok(exactMultiplier(card, copies) <= 20);
    }
  }
});

test('the card odds, the deck market and the replay all use one deck mix', () => {
  const opening = prices(marketById(newBook(7), DECK_ID)!.q, 20);
  DECK_SHARES.forEach((share, deck) => assert.ok(Math.abs(opening[deck] - share) < 1e-9));
  const players = Array.from({ length: 20 }, (_, seed) => makePlayers(seed + 1)).flat();
  DECK_SHARES.forEach((share, deck) => {
    const dealt = players.filter(p => p.deck === deck).length / players.length;
    assert.ok(Math.abs(dealt - share) < 0.015, `deck ${deck} dealt ${dealt}, priced ${share}`);
  });
});

test('a plain hit never pays back less than was staked', () => {
  for (const card of CARD_LIST) {
    assert.ok(cardOdds(card, sizes).hit > 1, `${card.name} ${card.set} pays ${cardOdds(card, sizes).hit}`);
  }
});
