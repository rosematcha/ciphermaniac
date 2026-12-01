import assert from 'node:assert/strict';
import test from 'node:test';

import { LIQUIDITY } from '../../shared/draft/book.ts';
import { cost, fill, prices, quote, seed, shownPrice, worstCase } from '../../shared/draft/lmsr.ts';

const near = (actual: number, expected: number, tolerance = 1e-9) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not within ${tolerance} of ${expected}`);

test('a seeded market opens at the chances it was given, and they sum to one', () => {
  const q = seed([0.21, 0.11, 0.68], 20, 0.02);
  const p = prices(q, 20);
  near(p[0], 0.21);
  near(p[1], 0.11);
  near(p[2], 0.68);
  near(
    p.reduce((a, b) => a + b, 0),
    1
  );
});

test('openers under the floor are lifted to it and the rest make room', () => {
  const p = prices(seed([0.005, 0.495, 0.5], 20, 0.02), 20);
  near(p[0], 0.02);
  near(p[1] + p[2], 0.98);
  near(p[1] / p[2], 0.99);
});

test('a quote matches the spec: 100 points at 21 with b = 20', () => {
  const q = seed([0.21, 0.79], 20, 0.02);
  const filled = quote(q, 20, 0, 100);
  assert.deepEqual(filled, { outcome: 0, shares: 4.36, charge: 100, payout: 436, average: 23 });
});

test('a binary quote matches the spec: 150 points at 64 with b = 5', () => {
  const filled = quote(seed([0.64, 0.36], 5, 0.1), 5, 0, 150);
  assert.equal(filled?.shares, 2.18);
  assert.equal(filled?.payout, 218);
  assert.equal(filled?.average, 68.9);
  assert.ok((filled?.charge ?? 0) <= 150);
});

test('the charge is what the rounded shares cost, rounded up, never more than the stake', () => {
  const q = seed([0.07, 0.93], 20, 0.02);
  const filled = quote(q, 20, 0, 100);
  assert.ok(filled);
  const exact = cost(fill(q, filled), 20) - cost(q, 20);
  assert.ok(filled.charge >= exact);
  assert.ok(filled.charge - exact < 1);
  assert.ok(filled.charge <= 100);
});

test('buying moves the price up for that outcome and down for the rest', () => {
  const q = seed([0.5, 0.3, 0.2], 20, 0.02);
  const filled = quote(q, 20, 1, 200);
  assert.ok(filled);
  const after = prices(fill(q, filled), 20);
  assert.ok(after[1] > 0.3);
  assert.ok(after[0] < 0.5 && after[2] < 0.2);
});

test('a stake too small to buy a hundredth of a share gets no quote', () => {
  assert.equal(quote(seed([0.98, 0.02], 20, 0.02), 20, 0, 0), null);
});

test('the house worst case is 100 · b · ln(1 / p0)', () => {
  assert.equal(Math.round(worstCase(20, 0.02)), 7824);
  assert.equal(Math.round(worstCase(5, 0.1)), 1151);
  // The deck market's, at its depth and floor.
  assert.equal(Math.round(worstCase(LIQUIDITY.deck.b, LIQUIDITY.deck.floor)), 39120);
});

test('large share counts do not overflow', () => {
  const p = prices([5000, 0, 0], 5);
  near(p[0], 1);
  assert.ok(Number.isFinite(cost([5000, 0, 0], 5)));
});

test('shown prices stay within 1 to 99', () => {
  assert.equal(shownPrice(0.001), 1);
  assert.equal(shownPrice(0.999), 99);
  assert.equal(shownPrice(0.214), 21);
});

test('after a large fill, both outcomes still quote a second pick', () => {
  for (const stake of [200_000, 400_000, 2_000_000]) {
    const first = quote(seed([0.5, 0.5], 5, 0.1), 5, 0, stake);
    assert.ok(first);
    const q = fill(seed([0.5, 0.5], 5, 0.1), first);
    for (const [outcome, next] of [
      [0, 100],
      [1, 100],
      [0, stake],
      [1, stake]
    ]) {
      const second = quote(q, 5, outcome, next);
      assert.ok(second, `outcome ${outcome} at ${next} after ${stake}`);
      assert.ok(second.charge <= next && second.payout >= 1);
    }
  }
});

test('a stake past where the exponential overflows still gets a quote', () => {
  const filled = quote(seed([0.64, 0.36], 5, 0.1), 5, 0, 400_000);
  assert.ok(filled);
  assert.ok(filled.charge <= 400_000);
  assert.equal(filled.payout, 400_223);
});

test('the payout is the whole hundredths of a share, with no second rounding', () => {
  const filled = quote(seed([0.23, 0.77], 20, 0.02), 20, 0, 27);
  assert.ok(filled);
  assert.equal(filled.payout, Math.round(filled.shares * 100));
});
