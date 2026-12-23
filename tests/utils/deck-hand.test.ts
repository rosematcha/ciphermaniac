import test from 'node:test';
import assert from 'node:assert/strict';
import { canStart, openingHand } from '../../src/lib/deckHand';
import { cardOdds } from '../../shared/decklist/odds';

function subsets(items: number[], size: number): number[][] {
  if (size === 0) {
    return [[]];
  }
  if (items.length < size) {
    return [];
  }
  const [first, ...rest] = items;
  return [...subsets(rest, size - 1).map(set => [first!, ...set]), ...subsets(rest, size)];
}

/** Counts every hand and every six prizes of a 14-card deck. */
function counted(starters: number, copies: number, starts: boolean) {
  const deck = [...Array(14).keys()];
  const mine = starts ? deck.slice(0, copies) : deck.slice(starters, starters + copies);
  let kept = 0;
  let opened = 0;
  let prized = 0;
  for (const hand of subsets(deck, 7).filter(cards => cards.some(card => card < starters))) {
    const left = deck.filter(card => !hand.includes(card));
    kept += left.length;
    opened += hand.some(card => mine.includes(card)) ? left.length : 0;
    // Six of the seven left are prizes: each prize set leaves one card out.
    prized += left.filter(out => mine.every(card => left.includes(card) && card !== out)).length;
  }
  return { opened: opened / kept, prized: prized / kept };
}

test('odds match every hand and prize set of a small deck', () => {
  for (const [starters, copies, starts] of [
    [1, 1, true],
    [2, 1, true],
    [4, 3, true],
    [2, 1, false],
    [1, 4, false],
    [3, 6, false]
  ] as const) {
    const exact = cardOdds(14, starters, copies, starts)!;
    const all = counted(starters, copies, starts);
    assert.ok(Math.abs(exact.opened - all.opened) < 1e-12);
    assert.ok(Math.abs(exact.prized - all.prized) < 1e-12);
  }
});

test('more copies than prizes are never all prized, and a deck with nothing to start has no odds', () => {
  assert.equal(cardOdds(60, 10, 7, false)!.prized, 0);
  assert.equal(cardOdds(60, 1, 59, false)!.prized, 0);
  assert.equal(cardOdds(60, 0, 4, false), null);
});

test('a hand is kept on a Basic, or a card that says it can start', () => {
  const facts = {
    evolvesFrom: new Map([
      ['MEG::028', 'raboot'],
      ['DLR::088', 'fletchinder'],
      ['SVI::086', 'kirlia']
    ]),
    canonicals: { 'Gardevoir ex': 'Gardevoir ex::SVI::086', 'Chien-Pao': 'Chien-Pao::SSP::056' }
  };
  const card = (name: string, set: string, number: string, category = 'pokemon') =>
    canStart({ name, set, number, category, count: 1 }, facts);
  assert.equal(card('Chien-Pao', 'SSP', '056'), true);
  assert.equal(card('Talonflame ex', 'DLR', '088'), false);
  // Online lists leave the zeros off.
  assert.equal(card('Talonflame ex', 'DLR', '88'), false);
  assert.equal(card('Cinderace', 'MEG', '28'), true);
  assert.equal(card('Arceus VSTAR', '30C', 'CC29'), false);
  // A printing the evolution data lacks.
  assert.equal(card('Gardevoir ex', 'PAF', '29'), false);
  assert.equal(card('Mewtwo V-UNION', 'SWSHP', '159'), false);
  assert.equal(card('Archen', 'WHT', '050'), false);
  assert.equal(card('Crispin', 'SCR', '133', 'trainer/supporter'), false);
});

test('a hand with nothing to start goes back until one has', () => {
  const cards = [
    { name: 'Basic', count: 1 },
    { name: 'Item', count: 59 }
  ];
  let thrownBack = 0;
  for (let i = 0; i < 40; i++) {
    const { hand, prizes, mulligans } = openingHand(cards, card => card.name === 'Basic');
    assert.equal(hand.length, 7);
    assert.equal(prizes.length, 6);
    assert.ok(hand.some(card => card.name === 'Basic'));
    thrownBack += mulligans;
  }
  assert.ok(thrownBack > 0);
  assert.equal(openingHand(cards, () => false).mulligans, 0);
  assert.equal(openingHand([{ name: 'Basic', count: 0 }, cards[1]!], card => card.name === 'Basic').mulligans, 0);
});
