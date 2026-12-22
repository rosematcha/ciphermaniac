/**
 * tests/data/archetype-rounds.test.ts
 * Per-archetype rounds: keyed to lists.json rows, for the Matchups tab's filters.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { buildEventArtifacts } from '../../shared/data/reports/eventArtifacts.ts';
import { type ArchetypeRoundsPayload, encodeRounds } from '../../shared/data/reports/archetypeRounds.ts';
import { type ListIndexPayload, listRowIds } from '../../shared/data/reports/listIndex.ts';
import { pairingRounds } from '../../shared/data/analysis/archetypeTrends.ts';
import { rowsFromRounds, tallyRounds } from '../../src/lib/matchups.ts';
import type { PlayerMatchRow } from '../../shared/data/reports/eventMatches.ts';
import type { NormalizedEvent } from '../../shared/data/contracts.ts';

const fixturesDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'data-pipeline');
const labs = JSON.parse(readFileSync(join(fixturesDir, 'labs-event.json'), 'utf8')) as NormalizedEvent;

test("an event's rounds point at the lists of the pilots who played them", () => {
  const artifacts = buildEventArtifacts(labs);
  const lists = artifacts.get('lists.json') as ListIndexPayload;
  const decks = artifacts.get('decks.json') as { playerId: string; player: string | null; archetype: string }[];
  const matches = artifacts.get('playerMatches.json') as PlayerMatchRow[];
  const roundsFiles = [...artifacts.keys()].filter(key => /^archetypes\/[^/]+\/rounds\.json$/.test(key));
  assert.ok(roundsFiles.length > 0);

  let checked = 0;
  for (const key of roundsFiles) {
    const payload = artifacts.get(key) as ArchetypeRoundsPayload;
    for (const [list, opponent, result] of payload.rounds) {
      if (list < 0) {
        continue;
      }
      const player = lists.decks[list][0];
      const deck = decks.find(d => (d.player ?? '') === player);
      assert.ok(deck, `no deck for list ${list}`);
      const played = matches.filter(m => m.playerId === deck.playerId);
      assert.ok(
        played.some(
          m =>
            m.opponentArchetype === payload.opponents[opponent] &&
            ['loss', 'win', 'tie', 'double_loss'][result] === m.outcome
        ),
        `round ${key}:${list} has no matching match row`
      );
      checked += 1;
    }
  }
  assert.ok(checked > 0);
});

test('list row ids skip decks without a published list', () => {
  const card = { name: 'Pikachu', count: 1 };
  assert.deepEqual(
    listRowIds([{ cards: [card] }, { hasDecklist: false, cards: [card] }, { cards: [] }, null, { cards: [card] }]),
    [0, -1, -1, -1, 1]
  );
});

test('rounds against an unknown or generic deck are left out', () => {
  const payload = encodeRounds([
    {
      list: 3,
      rounds: [
        { opponent: 'Dragapult', result: 'win' },
        { opponent: 'Other', result: 'loss' },
        { opponent: null, result: 'loss' },
        { opponent: 'Dragapult', result: 'double_loss' }
      ]
    }
  ]);
  assert.deepEqual(payload?.opponents, ['Dragapult']);
  assert.deepEqual(payload?.rounds, [
    [3, 0, 1],
    [3, 0, 3]
  ]);
  assert.equal(encodeRounds([{ list: 0, rounds: [{ opponent: 'Other', result: 'win' }] }]), null);
});

test('pairing rounds record each reported side once, naming classified opponents', () => {
  const rounds = pairingRounds(
    [
      {
        tournamentId: 't1',
        standings: [
          { player: 'a', deck: { name: 'Dragapult' } },
          { player: 'b', deck: { name: 'Slowking' } },
          { player: 'c' }
        ],
        pairings: [
          { player1: 'a', player2: 'b', winner: 'a' },
          { player1: 'a', player2: 'b', winner: 0 },
          { player1: 'b', player2: 'a', winner: -1 },
          { player1: 'a', player2: 'c', winner: 'c' },
          { player1: 'a', player2: 'c', winner: '' },
          { player1: '0', player2: 'a', winner: 0 },
          { player1: '', player2: 'a', winner: '' },
          { player1: 'b', winner: 'b' }
        ]
      }
    ],
    new Map([['t1\u0000c', 'Gardevoir']])
  );
  assert.deepEqual(rounds.get('t1\u0000a'), [
    { opponent: 'Slowking', result: 'win' },
    { opponent: 'Slowking', result: 'tie' },
    { opponent: 'Slowking', result: 'double_loss' },
    { opponent: 'Gardevoir', result: 'loss' },
    { opponent: null, result: 'tie' }
  ]);
  assert.deepEqual(
    rounds.get('t1\u00000')?.map(r => r.result),
    ['tie']
  );
  assert.equal(rounds.has('t1\u0000'), false);
  assert.deepEqual(
    rounds.get('t1\u0000b')?.map(r => r.result),
    ['loss', 'tie', 'double_loss']
  );
});

test('a filter recounts matchups from the rounds of the pilots it keeps', () => {
  const payload: ArchetypeRoundsPayload = {
    schemaVersion: 1,
    opponents: ['Slowking', 'Dragapult'],
    rounds: [
      [0, 0, 1],
      [0, 0, 1],
      [1, 0, 0],
      [-1, 0, 2],
      [2, 1, 1],
      [3, 1, 0],
      [4, 1, 1],
      [5, 1, 0],
      [6, 1, 2],
      [7, 1, 2]
    ]
  };
  const all = rowsFromRounds(
    tallyRounds(payload, () => true),
    'Dragapult',
    false
  );
  // Six mirror rounds are three pairings, and a mirror nobody split reads even despite its tie.
  assert.deepEqual(
    all.map(r => [r.opponentLabel, r.isMirror, r.wins, r.losses, r.ties, r.matches, Math.round(r.winRate)]),
    [
      ['Slowking', false, 2, 1, 1, 4, 58],
      ['Dragapult', true, 1, 1, 1, 3, 50]
    ]
  );
  const split = rowsFromRounds(
    tallyRounds(payload, list => list >= 4),
    'Dragapult',
    true
  );
  assert.deepEqual(
    split.map(r => [r.wins, r.losses, r.ties, r.matches]),
    [[1, 1, 2, 4]]
  );
  const kept = tallyRounds(payload, list => list !== 1);
  assert.deepEqual(kept.get('slowking'), {
    label: 'Slowking',
    wins: 2,
    losses: 0,
    ties: 1,
    doubleLosses: 0,
    matches: 3
  });
});
