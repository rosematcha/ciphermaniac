/**
 * Regression tests for the player aggregator pipeline fixes:
 *   P-04 — content fingerprint forces rerun even when the tournament key set
 *          is unchanged.
 *   P-05 — a transient/corrupt slice load aborts publication (throws) rather
 *          than publishing aggregates built from the surviving slices.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { buildPlayerAggregates } from '../../shared/onlineMeta/playerAggregator.js';
import { makeEnv } from '../__utils__/reportsEnv.ts';

function playerRow(overrides: Record<string, unknown> = {}) {
  return {
    tpId: 1,
    playerId: 1,
    name: 'Ash Ketchum',
    country: 'US',
    placement: 1,
    wins: 5,
    losses: 1,
    ties: 0,
    madePhase2: true,
    madeTopCut: true,
    ...overrides
  };
}

// ---------------------------------------------------------------------------
// P-04 — content fingerprint
// ---------------------------------------------------------------------------

test('P-04: rerun rewrites profiles when tournament content changes under the same key', async () => {
  const KEY = '2026-01-15, Regional Foo';
  const store: Record<string, string> = {
    'reports/tournaments.json': JSON.stringify([KEY]),
    [`reports/${KEY}/players.json`]: JSON.stringify([playerRow()]),
    [`reports/${KEY}/decks.json`]: JSON.stringify([]),
    [`reports/${KEY}/meta.json`]: JSON.stringify({ fetchedAt: '2026-01-16T00:00:00.000Z' })
  };
  const env = makeEnv(store);

  const first = await buildPlayerAggregates(env);
  assert.equal(first.skippedNoChanges, false);
  assert.equal(first.profilesWritten, 1);

  // Second run, nothing changed → fast path skip.
  const second = await buildPlayerAggregates(env);
  assert.equal(second.skippedNoChanges, true);
  assert.equal(second.profilesWritten, 0);

  // Correct the placement AND bump the fingerprint (as a re-download would).
  store[`reports/${KEY}/players.json`] = JSON.stringify([playerRow({ placement: 4 })]);
  store[`reports/${KEY}/meta.json`] = JSON.stringify({ fetchedAt: '2026-01-17T00:00:00.000Z' });

  const third = await buildPlayerAggregates(env);
  assert.equal(third.skippedNoChanges, false, 'fingerprint change must defeat the fast path');
  assert.equal(third.profilesWritten, 1, 'the affected player profile must be rewritten');

  const profile = JSON.parse(store['players/1/profile.json']);
  assert.equal(profile.summary.bestPlacement, 4, 'corrected placement must be persisted');
});

test('P-04: an external fingerprint stands in for a meta without fetch timestamps', async () => {
  const KEY = '2026-01-20, Regional Immutable';
  const store: Record<string, string> = {
    'reports/tournaments.json': JSON.stringify([KEY]),
    [`reports/${KEY}/players.json`]: JSON.stringify([playerRow()]),
    [`reports/${KEY}/decks.json`]: JSON.stringify([]),
    [`reports/${KEY}/meta.json`]: JSON.stringify({ name: 'Regional Immutable', updatedAt: null })
  };
  const env = makeEnv(store);
  const roots: Record<string, string> = { [KEY]: '/releases/v1/events/immutable/aaaaaaaaaaaa' };
  const fingerprintOf = (key: string) => roots[key];

  await buildPlayerAggregates(env, { fingerprintOf });
  const manifest = JSON.parse(store['players/_manifest.json']);
  assert.equal(manifest.fingerprints[KEY], roots[KEY], 'the manifest must record the external fingerprint');

  const unchanged = await buildPlayerAggregates(env, { fingerprintOf });
  assert.equal(unchanged.skippedNoChanges, true, 'an unchanged root must take the fast path');

  store[`reports/${KEY}/players.json`] = JSON.stringify([playerRow({ placement: 4 })]);
  roots[KEY] = '/releases/v1/events/immutable/bbbbbbbbbbbb';
  const moved = await buildPlayerAggregates(env, { fingerprintOf });
  assert.equal(moved.skippedNoChanges, false, 'a new root must defeat the fast path');
  assert.equal(JSON.parse(store['players/1/profile.json']).summary.bestPlacement, 4);
});

test('P-04: legacy manifest without fingerprints forces a rebuild', async () => {
  const KEY = '2026-02-01, Regional Bar';
  const store: Record<string, string> = {
    'reports/tournaments.json': JSON.stringify([KEY]),
    [`reports/${KEY}/players.json`]: JSON.stringify([playerRow()]),
    [`reports/${KEY}/decks.json`]: JSON.stringify([]),
    [`reports/${KEY}/meta.json`]: JSON.stringify({ fetchedAt: '2026-02-02T00:00:00.000Z' }),
    // Manifest shaped like the pre-fix version: keys match, but no fingerprints.
    'players/_manifest.json': JSON.stringify({
      generatedAt: '2026-01-01T00:00:00.000Z',
      tournamentKeys: [KEY],
      players: { '1': [KEY] }
    })
  };
  const env = makeEnv(store);

  const result = await buildPlayerAggregates(env);
  assert.equal(result.skippedNoChanges, false, 'missing fingerprints must not short-circuit');
});

// ---------------------------------------------------------------------------
// P-05 — abort on slice load failure
// ---------------------------------------------------------------------------

test('P-05: a transient slice failure aborts publication instead of publishing partial data', async () => {
  const GOOD = '2026-03-01, Good Event';
  const BAD = '2026-03-08, Broken Event';
  const store: Record<string, string> = {
    'reports/tournaments.json': JSON.stringify([GOOD, BAD]),
    [`reports/${GOOD}/players.json`]: JSON.stringify([playerRow()]),
    [`reports/${GOOD}/decks.json`]: JSON.stringify([]),
    [`reports/${GOOD}/meta.json`]: JSON.stringify({ fetchedAt: '2026-03-02T00:00:00.000Z' })
  };
  // players.json for BAD throws on read (transport failure, not a 404).
  const env = makeEnv(store, new Set([`reports/${BAD}/players.json`]));

  await assert.rejects(() => buildPlayerAggregates(env), /players\.json/);
  // Publication must not have happened.
  assert.equal(store['players/index.json'], undefined);
  assert.equal(store['players/_manifest.json'], undefined);
});

test('P-05: a genuinely missing slice is skipped, not fatal', async () => {
  const GOOD = '2026-03-01, Good Event';
  const MISSING = '2026-03-08, Absent Event';
  const store: Record<string, string> = {
    'reports/tournaments.json': JSON.stringify([GOOD, MISSING]),
    [`reports/${GOOD}/players.json`]: JSON.stringify([playerRow()]),
    [`reports/${GOOD}/decks.json`]: JSON.stringify([]),
    [`reports/${GOOD}/meta.json`]: JSON.stringify({ fetchedAt: '2026-03-02T00:00:00.000Z' })
    // MISSING/* intentionally absent → getJson returns missing.
  };
  const env = makeEnv(store);

  const result = await buildPlayerAggregates(env);
  assert.equal(result.tournamentsSkipped, 1);
  assert.equal(result.tournamentsScanned, 1);
  assert.ok(store['players/_manifest.json'], 'a partial-but-valid run still publishes');
});
