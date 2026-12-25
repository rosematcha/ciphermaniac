/** Matchup records counted from pairing sheets. */

import test from 'node:test';
import assert from 'node:assert/strict';

import { buildMatchupMatrix } from '../../shared/data/analysis/archetypeTrends.js';

// ============================================================================
// Helper Factories
// ============================================================================

function makeStanding(playerId: string, deckName: string, placing = 1) {
  return {
    player: playerId,
    name: `Player ${playerId}`,
    placing,
    deck: { id: deckName.toLowerCase().replace(/\s+/g, '-'), name: deckName }
  };
}

function makePairing(player1: string, player2: string | null, winner: string | 0 | -1, round = 1) {
  return { round, player1, player2, winner };
}

test('buildMatchupMatrix aggregates wins/losses/ties correctly', () => {
  const targetArchetype = 'Dragapult Dusknoir';

  const pairingsData = [
    {
      tournamentId: 't1',
      standings: [
        makeStanding('p1', 'Dragapult Dusknoir'),
        makeStanding('p2', 'Gholdengo Lunatone'),
        makeStanding('p3', 'Gardevoir'),
        makeStanding('p4', 'Dragapult Dusknoir') // Mirror opponent
      ],
      pairings: [
        // Games vs Gholdengo (need at least 3 for threshold)
        makePairing('p1', 'p2', 'p1'), // Dragapult beats Gholdengo
        makePairing('p1', 'p2', 'p2'), // Gholdengo beats Dragapult
        makePairing('p4', 'p2', 'p2'), // Gholdengo beats Dragapult
        makePairing('p4', 'p2', 'p4'), // Dragapult beats Gholdengo
        // Games vs Gardevoir (need at least 3 for threshold)
        makePairing('p1', 'p3', 'p3'), // Gardevoir beats Dragapult
        makePairing('p1', 'p3', 'p1'), // Dragapult beats Gardevoir
        makePairing('p4', 'p3', 'p3'), // Gardevoir beats Dragapult
        // Mirror matches (need at least 3)
        makePairing('p1', 'p4', 'p1'), // Dragapult mirror - p1 wins
        makePairing('p1', 'p4', 'p4'), // Dragapult mirror - p4 wins
        makePairing('p1', 'p4', 0) // Dragapult mirror - tie
      ]
    }
  ];

  const result = buildMatchupMatrix(targetArchetype, pairingsData, 3);

  // Check Gholdengo matchup (4 games total)
  assert.ok(result['Gholdengo Lunatone'], 'Should have Gholdengo matchup');
  const gholdengo = result['Gholdengo Lunatone'];
  assert.strictEqual(gholdengo.wins, 2, 'Should have 2 wins vs Gholdengo');
  assert.strictEqual(gholdengo.losses, 2, 'Should have 2 losses vs Gholdengo');
  assert.strictEqual(gholdengo.total, 4, 'Should have 4 total games vs Gholdengo');

  // Check Gardevoir matchup (3 games total)
  assert.ok(result.Gardevoir, 'Should have Gardevoir matchup');
  const gardevoir = result.Gardevoir;
  assert.strictEqual(gardevoir.wins, 1, 'Should have 1 win vs Gardevoir');
  assert.strictEqual(gardevoir.losses, 2, 'Should have 2 losses vs Gardevoir');

  // Mirror matches (both players on the target archetype) are kept as a
  // self-keyed entry — the frontend renders the "(mirror)" row from it — but
  // counted symmetrically so pairing order can't bias the record (P-26).
  assert.ok(result['Dragapult Dusknoir'], 'Mirror matchup should keep its self-keyed entry');
  const mirror = result['Dragapult Dusknoir'];
  assert.strictEqual(mirror.total, 3, 'Mirror counts each match once');
  assert.strictEqual(mirror.ties, 1, 'Mirror ties recorded');
  assert.strictEqual(mirror.wins, mirror.losses, 'Mirror record is symmetric');
  assert.strictEqual(mirror.winRate, 50, 'Mirror win rate pinned at 50');
});

test('buildMatchupMatrix handles double losses (winner = -1)', () => {
  const targetArchetype = 'TestDeck';

  const pairingsData = [
    {
      tournamentId: 't1',
      standings: [makeStanding('p1', 'TestDeck'), makeStanding('p2', 'OpponentDeck')],
      pairings: [
        makePairing('p1', 'p2', -1), // Double loss
        makePairing('p1', 'p2', 'p1'), // Win
        makePairing('p1', 'p2', 'p1'), // Win
        makePairing('p1', 'p2', 'p1') // Win - now 4 total games
      ]
    }
  ];

  const result = buildMatchupMatrix(targetArchetype, pairingsData, 3);

  const opponent = result.OpponentDeck;
  assert.ok(opponent, 'Should have matchup data');
  assert.strictEqual(opponent.losses, 1, 'Double loss counts as 1 loss');
  assert.strictEqual(opponent.wins, 3, 'Should have 3 wins');
});

test('buildMatchupMatrix skips byes (no player2)', () => {
  const targetArchetype = 'TestDeck';

  const pairingsData = [
    {
      tournamentId: 't1',
      standings: [makeStanding('p1', 'TestDeck'), makeStanding('p2', 'OpponentDeck')],
      pairings: [
        makePairing('p1', null, 'p1'), // Bye - should be skipped
        makePairing('p1', 'p2', 'p1'),
        makePairing('p1', 'p2', 'p1'),
        makePairing('p1', 'p2', 'p1') // 3 real games
      ]
    }
  ];

  const result = buildMatchupMatrix(targetArchetype, pairingsData, 3);

  const opponent = result.OpponentDeck;
  assert.ok(opponent, 'Should have matchup data');
  assert.strictEqual(opponent.total, 3, 'Should only count real games, not byes');
});

test('buildMatchupMatrix filters out matchups with insufficient sample size', () => {
  const targetArchetype = 'TestDeck';

  const pairingsData = [
    {
      tournamentId: 't1',
      standings: [
        makeStanding('p1', 'TestDeck'),
        makeStanding('p2', 'FrequentOpponent'),
        makeStanding('p3', 'RareOpponent')
      ],
      pairings: [
        // 5 games vs FrequentOpponent (above threshold)
        makePairing('p1', 'p2', 'p1'),
        makePairing('p1', 'p2', 'p1'),
        makePairing('p1', 'p2', 'p1'),
        makePairing('p1', 'p2', 'p1'),
        makePairing('p1', 'p2', 'p1'),
        // Only 2 games vs RareOpponent (below the minGames floor of 3)
        makePairing('p1', 'p3', 'p1'),
        makePairing('p1', 'p3', 'p1')
      ]
    }
  ];

  const result = buildMatchupMatrix(targetArchetype, pairingsData, 3);

  assert.ok(result.FrequentOpponent, 'Should include frequent matchup');
  assert.ok(!result.RareOpponent, 'Should filter out rare matchup (< 3 games)');
});

test('buildMatchupMatrix counts ties and takes winRate over every game', () => {
  const targetArchetype = 'TestDeck';

  const pairingsData = [
    {
      tournamentId: 't1',
      standings: [makeStanding('p1', 'TestDeck'), makeStanding('p2', 'OpponentDeck')],
      pairings: [
        makePairing('p1', 'p2', 'p1'), // Win
        makePairing('p1', 'p2', 'p1'), // Win
        makePairing('p1', 'p2', 'p2'), // Loss
        makePairing('p1', 'p2', 0) // Tie
      ]
    }
  ];

  const result = buildMatchupMatrix(targetArchetype, pairingsData, 3);

  const opponent = result.OpponentDeck;
  assert.deepStrictEqual([opponent.wins, opponent.losses, opponent.ties, opponent.total], [2, 1, 1, 4]);
  // Win rate = wins / total = 2 / 4 = 50%
  assert.strictEqual(opponent.winRate, 50, 'Win rate should be 50%');
});

test('buildMatchupMatrix aggregates across multiple tournaments', () => {
  const targetArchetype = 'Pikachu';

  const pairingsData = [
    {
      tournamentId: 't1',
      standings: [makeStanding('p1', 'Pikachu'), makeStanding('p2', 'Charizard')],
      pairings: [makePairing('p1', 'p2', 'p1'), makePairing('p1', 'p2', 'p1')]
    },
    {
      tournamentId: 't2',
      standings: [makeStanding('p3', 'Pikachu'), makeStanding('p4', 'Charizard')],
      pairings: [
        makePairing('p3', 'p4', 'p4'), // Loss
        makePairing('p3', 'p4', 'p3') // Win
      ]
    }
  ];

  const result = buildMatchupMatrix(targetArchetype, pairingsData, 3);

  const charizard = result.Charizard;
  assert.ok(charizard, 'Should have Charizard matchup');
  assert.strictEqual(charizard.wins, 3, 'Should have 3 wins total across tournaments');
  assert.strictEqual(charizard.losses, 1, 'Should have 1 loss');
  assert.strictEqual(charizard.total, 4, 'Should have 4 total games');
});

test('buildMatchupMatrix returns nothing for empty input or opponents with no known deck', () => {
  assert.deepStrictEqual(buildMatchupMatrix('TestDeck', []), {}, 'empty input');

  const targetArchetype = 'TestDeck';

  const pairingsData = [
    {
      tournamentId: 't1',
      standings: [
        makeStanding('p1', 'TestDeck')
        // p2 not in standings - deck unknown
      ],
      pairings: [
        makePairing('p1', 'p2', 'p1'), // Should be skipped - unknown opponent
        makePairing('p1', 'p3', 'p1') // Should be skipped - unknown opponent
      ]
    }
  ];

  const result = buildMatchupMatrix(targetArchetype, pairingsData, 3);

  // No matchups should be recorded since opponents are unknown
  assert.deepStrictEqual(result, {}, 'Should skip matches with unknown decks');
});

test('buildMatchupMatrix counts mirror matches symmetrically (P-26)', () => {
  const pairingsData = [
    {
      tournamentId: 't1',
      standings: [makeStanding('p1', 'TestDeck'), makeStanding('p2', 'TestDeck')],
      pairings: [makePairing('p1', 'p2', 'p1'), makePairing('p1', 'p2', 'p1'), makePairing('p1', 'p2', 'p1')]
    }
  ];

  const result = buildMatchupMatrix('TestDeck', pairingsData, 3);
  const mirror = result.TestDeck;
  assert.ok(mirror, 'Mirror-only pairings keep the self-keyed entry');
  assert.strictEqual(mirror.total, 3, 'Each mirror match counted once');
  assert.strictEqual(mirror.winRate, 50, 'Win rate pinned at 50 regardless of who is player1');
  assert.strictEqual(mirror.wins + mirror.losses + mirror.ties, 3, 'Record reconciles with total');
  assert.ok(Math.abs(mirror.wins - mirror.losses) <= 1, 'Wins and losses split as evenly as possible');
});
