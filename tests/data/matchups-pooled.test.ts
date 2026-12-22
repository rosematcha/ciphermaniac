/**
 * Matchups counted over the online window and the in-person majors together:
 * the record is a plain sum, each event's lists are filtered by its own
 * numbers, and a share is out of every deck counted.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { pooledShares, type RoundsSource, rowsFromRounds, tallySources } from '../../src/lib/matchups.ts';
import type { ArchetypeIndexEntry } from '../../src/types/index.ts';

// Results are indexes into loss, win, tie, double loss. Every source numbers its lists from 0.
const online: RoundsSource = {
  tournament: 'Online',
  rounds: {
    schemaVersion: 1,
    opponents: ['Crustle', 'Dragapult'],
    rounds: [
      [0, 0, 1],
      [0, 0, 0],
      [1, 0, 3],
      [0, 1, 1],
      [1, 1, 0]
    ]
  }
};
const major = (tournament: string): RoundsSource => ({
  tournament,
  rounds: {
    schemaVersion: 1,
    opponents: ["N's Zoroark", 'Crustle', 'Dragapult'],
    rounds: [
      [0, 1, 1],
      [0, 1, 2],
      [1, 1, 1],
      [1, 0, 0],
      [0, 2, 1],
      [1, 2, 0]
    ]
  }
});
const live = [major('Las Vegas'), major('Stuttgart')];

const FIELDS = ['wins', 'losses', 'ties', 'doubleLosses', 'matches'] as const;
const rows = (sources: RoundsSource[]) =>
  new Map(rowsFromRounds(tallySources(sources, null), 'Dragapult', false).map(row => [row.opponentLabel, row]));

test('every Both record is the Online record plus the In person record', () => {
  const [both, on, off] = [rows([online, ...live]), rows([online]), rows(live)];
  assert.deepEqual([...both.keys()].sort(), ['Crustle', 'Dragapult', "N's Zoroark"]);
  for (const [opponent, row] of both) {
    for (const field of FIELDS) {
      const sum = (on.get(opponent)?.[field] ?? 0) + (off.get(opponent)?.[field] ?? 0);
      assert.equal(row[field], sum, `${opponent} ${field}`);
    }
  }
  const { wins, losses, ties, doubleLosses } = both.get('Crustle')!;
  assert.deepEqual([wins, losses, ties, doubleLosses], [5, 1, 2, 1]);
  assert.equal(both.get('Dragapult')?.winRate, 50, 'the mirror still reads even');
});

test('a list is kept by its event and number, as events reuse the numbers', () => {
  const kept = tallySources([online, ...live], tournament => list => tournament === 'Las Vegas' && list === 0);
  assert.deepEqual(kept.get('crustle'), { label: 'Crustle', wins: 1, losses: 0, ties: 1, doubleLosses: 0, matches: 2 });
  assert.equal(kept.has('ns_zoroark'), false);
});

test('spellings of one deck make one row, and one mirror halved once', () => {
  const spelled = (tournament: string, crustle: string, dragapult: string): RoundsSource => ({
    tournament,
    // An odd tie in each source: halved apart, the mirror would count a tie twice.
    rounds: {
      schemaVersion: 1,
      opponents: [crustle, dragapult],
      rounds: [
        [0, 0, 1],
        [0, 1, 2],
        [1, 1, 1],
        [1, 1, 0]
      ]
    }
  });
  const both = rows([spelled('Online', 'Crustle', 'Dragapult'), spelled('Las Vegas', 'crustle', 'dragapult')]);
  assert.deepEqual([...both.keys()], ['Crustle', 'Dragapult'], 'under the first spelling');
  assert.equal(both.get('Crustle')?.wins, 2);
  const { ties, matches } = both.get('Dragapult')!;
  assert.deepEqual([ties, matches], [1, 3]);
});

const entry = (label: string, deckCount: number, percent: number): ArchetypeIndexEntry => ({
  name: label.toLowerCase(),
  label,
  deckCount,
  percent,
  thumbnails: []
});

test('a share is out of every deck counted, those too rare for an index included', () => {
  // 100 online decks, 40 of them left out of the index, and 300 at the major, all of them in it.
  const index = [entry('Crustle', 50, 50), entry('Dragapult', 10, 10)];
  const majors = { index: [entry('Dragapult', 90, 30), entry("N's Zoroark", 210, 70)] };
  const listed = new Map([
    ['dragapult', 9],
    ['ns_zoroark', 30]
  ]);
  const share = pooledShares([{ index, listed }, majors]);
  assert.equal(share('Dragapult'), 25, 'the index count wins');
  assert.equal(share('Crustle'), 12.5, 'a major whose index holds every deck had none');
  assert.equal(share("N's Zoroark"), 60, 'the lists count what the index leaves out');
  assert.equal(share('Slowking'), null, 'no scope saw it');

  const waiting = pooledShares([{ index, listed: null }, majors]);
  assert.equal(waiting("N's Zoroark"), null, 'unknown until the lists are in, not the share at the majors');
  assert.equal(waiting('Dragapult'), 25);
});

test('a scope of unknown size leaves every share unknown', () => {
  assert.equal(pooledShares([{ index: [] }, { index: [entry('Dragapult', 90, 30)] }])('Dragapult'), null);
});
