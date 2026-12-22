import assert from 'node:assert/strict';
import test from 'node:test';

import type { HistoryRow } from '../../shared/data/history.ts';
import type { PlayHistory } from '../../src/lib/data/history.ts';
import { historyHref, historyView } from '../../src/pages/history/model.ts';

const ONLINE = 'Online - Last 14 Days';
const STUTTGART = '2026-11-28, Regional Championship Stuttgart';

function played(rows: HistoryRow[], majors: number[] = [], apart?: string[]): PlayHistory {
  const events = majors.map((_, index): [string, number] => [
    `202${5 + Math.floor(index / 6)}-0${(index % 6) + 1}-15, Regional Championship City${index}`,
    1000
  ]);
  return { id: '024', events, entry: { majors: majors.map((decks, index) => [index, decks]), rows, apart } };
}

const lines = (rows: HistoryRow[], current = ONLINE) =>
  historyView(played(rows), current)?.places.map(({ name, line }) => `${name}: ${line}`);

test('each format says its share, then its copies or its wins', () => {
  assert.deepEqual(
    lines([
      { key: 'format:expanded', decks: 41, pct: 5.19, copies: [2], always: true },
      { key: 'format:eternal', decks: 56, pct: 46.28, copies: [1] },
      { key: 'format:glc', decks: 180, pct: 0.42, copies: [2, 3] },
      { key: 'format:rspk', decks: 9, pct: 4.3, wins: 1 },
      { key: 'format:efg', decks: 3413, pct: 7.94, wins: 79 }
    ]),
    [
      'Expanded: 5% of decks, 2 copies',
      'Eternal: 46% of decks, usually 1 copy',
      'GLC: <1% of decks, 2 or 3 copies',
      'RS-PK: 4% of decks, won 1 event',
      'EFG: 8% of decks, won 79 events'
    ]
  );
});

test('City Leagues are set against Standard here, and Standard goes by its name', () => {
  const league = { key: 'format:city-leagues', decks: 234, pct: 12.49 };
  assert.deepEqual(lines([{ ...league, online: { decks: 185, pct: 2.31 } }]), [
    'Japan’s City Leagues: 12% of decks, 2% online here'
  ]);
  assert.deepEqual(lines([{ ...league, online: { decks: 0, pct: 0 } }]), [
    'Japan’s City Leagues: 12% of decks, none online here'
  ]);
  assert.deepEqual(lines([{ key: ONLINE, decks: 185, pct: 2.31 }], 'format:glc'), ['Standard: 2% of online decks']);
});

test('the report on screen gets no row, and History goes when nothing is left', () => {
  const rows = [{ key: 'format:glc', decks: 50, pct: 20 }];
  assert.deepEqual(lines(rows, 'format:glc'), undefined);
  assert.equal(historyView(null, ONLINE), null);
  assert.equal(historyView(played(rows, [], ['format:rspk']), 'format:rspk'), null);
});

test('one major is a row, two to seven a list without the one on screen, eight a chart with it', () => {
  const one = historyView(played([], [2]), ONLINE)!;
  assert.deepEqual([one.majors[0].line, one.chart], ['2 decks, Jan 2025', false]);
  const some = played([], [30, 4, 200]);
  const list = historyView(some, some.events[2][0])!;
  assert.deepEqual(
    list.majors.map(({ city, when, share }) => [city, when, share]),
    [
      ['City1', 'Feb 2025', '4 decks'],
      ['City0', 'Jan 2025', '3%']
    ]
  );
  assert.equal(list.upTo, 'up to 3% of decks');
  const many = played([], [5, 6, 7, 8, 9, 9, 9, 9]);
  const chart = historyView(many, many.events[0][0])!;
  assert.deepEqual([chart.chart, chart.majors.length, chart.upTo], [true, 8, 'under 1% of decks']);
  // Scaled to 2%, so a card in under 1% of decks never fills the chart.
  assert.equal(chart.majors[4].height.toFixed(2), '0.45');
});

test('every row names its report in the link, Standard included', () => {
  assert.equal(historyHref('/cards/JTG/024', ONLINE), '/cards/JTG/024?scope=online');
  assert.equal(
    historyHref('/archetypes/gardevoir', STUTTGART),
    '/archetypes/gardevoir?scope=2026-11-28-regional-championship-stuttgart'
  );
});
