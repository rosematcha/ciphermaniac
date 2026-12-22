/**
 * MatchupsPanel presentation logic.
 *
 * The matchup math is tested in tests/data/matchups-*.test.ts. This covers the
 * layer above it — wording and ordering — which is what a reader actually sees.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import {
  changeFrom,
  deltaToneClass,
  formatDeltaPp,
  formatDeltaRange,
  formatPlusMinus,
  formatRange,
  formatShare,
  formatWinRate,
  rateToneClass,
  sortRows,
  toneClass
} from '../../src/components/matchupsPanel/model.ts';

// ---------------------------------------------------------------------------
// Formatters
// ---------------------------------------------------------------------------

test('win rate rounds to a whole percent, and an absent one reads as an em dash, not zero', () => {
  const cases = [
    [52.4, '52%'],
    [0, '0%'],
    [100, '100%'],
    [null, '—'],
    [Number.NaN, '—'],
    [Infinity, '—']
  ] as const;
  for (const [input, expected] of cases) {
    assert.equal(formatWinRate(input), expected, String(input));
  }
});

test('field share is a whole percent, under one reads <1%, and an unknown one renders nothing', () => {
  const cases = [
    [12.74, '13%'],
    [0.4, '<1%'],
    [0, '0%'],
    [null, ''],
    [Number.NaN, '']
  ] as const;
  for (const [input, expected] of cases) {
    assert.equal(formatShare(input), expected, String(input));
  }
});

test('lens deltas are signed percentage points', () => {
  assert.equal(formatDeltaPp(4.6), '+5pp');
  assert.equal(formatDeltaPp(-4.6), '-5pp');
  assert.equal(formatDeltaPp(0), '0pp', 'zero is unsigned');
  assert.equal(formatDeltaPp(0.3), '0pp', 'a change that rounds to zero is unsigned too');
  assert.equal(formatDeltaPp(null), '—');
});

test('confidence ranges use compact whole-number text', () => {
  assert.equal(formatRange({ low: 46.6, high: 59.2 }), '47–59%');
  assert.equal(formatDeltaRange({ low: -2.4, high: 14.2, excludesZero: false }), '-2 to +14');
  assert.equal(formatPlusMinus({ low: 47, high: 53 }), '±3');
  assert.equal(formatRange(null), '—');
  assert.equal(formatDeltaRange(null), '—');
  assert.equal(formatPlusMinus(null), '');
});

test('lens delta tone requires an interval excluding zero', () => {
  assert.equal(deltaToneClass(8, { low: -1, high: 17, excludesZero: false }), 'mu-flat');
  assert.equal(deltaToneClass(8, { low: 2, high: 14, excludesZero: true }), 'mu-pos');
});

// ---------------------------------------------------------------------------
// Tone — the non-colour encoding
// ---------------------------------------------------------------------------

test('tone splits at 50%, reading neutral within half a point of even and with no data', () => {
  const cases = [
    [51, 'mu-pos'],
    [49, 'mu-neg'],
    [50, 'mu-flat'],
    [50.4, 'mu-flat'],
    [49.6, 'mu-flat'],
    [50.6, 'mu-pos'],
    // No data reads neutral rather than unfavored.
    [null, 'mu-flat'],
    [Number.NaN, 'mu-flat']
  ] as const;
  for (const [input, expected] of cases) {
    assert.equal(toneClass(input), expected, String(input));
  }
});

// ---------------------------------------------------------------------------
// Sorting
// ---------------------------------------------------------------------------

const row = (name: string, prevalence: number | null, wins: number, matches: number) => ({
  name,
  prevalence,
  winRate: (wins / matches) * 100,
  matches
});
const rows = [row('a', 5, 65, 100), row('b', 20, 40, 100), row('c', null, 30, 60), row('d', 10, 3, 3)];
const names = (sorted: { name: string }[]) => sorted.map(r => r.name).join('');

test('share sorts with unknown shares last in either direction', () => {
  assert.equal(names(sortRows(rows, { key: 'share', descending: true })), 'bdac');
  assert.equal(names(sortRows(rows, { key: 'share', descending: false })), 'adbc');
});

test('win rate sorts on the sample-adjusted rate, so a 3-0 opponent stays below a proven 65%', () => {
  assert.equal(names(sortRows(rows, { key: 'winRate', descending: true })), 'adcb');
});

test('win rate sorts on the rate shown, which a quality-weighted profile takes from more than the record', () => {
  const weighted = [
    { name: 'a', prevalence: 5, winRate: 52, matches: 100 },
    { name: 'b', prevalence: 5, winRate: 58, matches: 100 }
  ];
  assert.equal(names(sortRows(weighted, { key: 'winRate', descending: true })), 'ba');
});

test('sorting does not mutate the input', () => {
  const input = [...rows];
  sortRows(input, { key: 'winRate', descending: true });
  assert.equal(names(input), 'abcd');
});

// ---------------------------------------------------------------------------
// vs all
// ---------------------------------------------------------------------------

test('vs all brackets its own change, and agrees with the left-out rounds on chance', () => {
  // 340 of 400 rounds kept at 60%, against 57% overall: the rest went 40%.
  const change = changeFrom({ wins: 204, ties: 0, matches: 340 }, { wins: 228, ties: 0, matches: 400 });
  assert.equal(Math.round(change.delta), 3);
  assert.ok(change.interval && change.interval.low > 0 && change.interval.high < 6, JSON.stringify(change));
  assert.equal(deltaToneClass(change.delta, change.interval), 'mu-pos');
});

test('vs all stays untoned when either side is too small to trust, however lopsided', () => {
  const change = changeFrom({ wins: 2, ties: 0, matches: 2 }, { wins: 32, ties: 0, matches: 62 });
  assert.equal(Math.round(change.delta), 48);
  assert.equal(change.interval, null);
  assert.equal(deltaToneClass(change.delta, change.interval), 'mu-flat');
});

test('a win rate takes a color only when its range stays on one side of 50%', () => {
  assert.equal(rateToneClass(42, { low: 39, high: 45 }), 'mu-neg');
  assert.equal(rateToneClass(63, { low: 51, high: 74 }), 'mu-pos');
  assert.equal(rateToneClass(65, { low: 46, high: 80 }), 'mu-flat');
  assert.equal(rateToneClass(100, null), 'mu-flat');
});
