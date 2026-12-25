/**
 * tests/data/matchup-profiles.test.ts
 * Matchup-profile quality-model builder from normalized events.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { buildMatchupProfiles } from '../../shared/data/reports/matchupProfiles.ts';
import type { NormalizedEvent } from '../../shared/data/contracts.ts';

const fixturesDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'data-pipeline');
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
const matches = (pairs: { matches: number }[]) => sum(pairs.map(pair => pair.matches));
const weight = (pairs: { weightedMatches: number }[]) => sum(pairs.map(pair => pair.weightedMatches));
const labs = JSON.parse(readFileSync(join(fixturesDir, 'labs-event.json'), 'utf8')) as NormalizedEvent;

test('counts decided/tie/double_loss matches with known archetypes', () => {
  const body = buildMatchupProfiles(labs);
  // 101v102 decided + 103v104 tie + 101v102 double_loss = 3; byes/unpaired excluded.
  assert.strictEqual(matches(body.profiles.all.byArchetypePair), 3);
});

test('casing variants of one archetype collapse (mirror not split) — D3', () => {
  const body = buildMatchupProfiles(labs);
  const gardevoir = body.profiles.all.byArchetypePair.find(p => p.archetypeA === 'Gardevoir ex');
  assert.ok(gardevoir, 'Gardevoir mirror pair present');
  // archetypeA === archetypeB proves "Gardevoir ex" and "gardevoir EX" merged.
  assert.strictEqual(gardevoir.archetypeA, gardevoir.archetypeB);
  assert.strictEqual(gardevoir.matches, 2); // decided + double_loss
  assert.strictEqual(gardevoir.doubleLosses, 1);
  assert.strictEqual(gardevoir.winsA, 1);
});

test('a tie splits half a win to each side and counts as a tie', () => {
  const body = buildMatchupProfiles(labs);
  const charizard = body.profiles.all.byArchetypePair.find(p => p.archetypeA === 'Charizard Pidgeot');
  assert.ok(charizard);
  assert.strictEqual(charizard.ties, 1);
  assert.strictEqual(charizard.winsA, 0.5);
  assert.strictEqual(charizard.winsB, 0.5);
});

test('quality weighting differs from unweighted', () => {
  const body = buildMatchupProfiles(labs);
  assert.strictEqual(weight(body.profiles.all.byArchetypePair), 3);
  assert.notStrictEqual(weight(body.profiles.qualityWeighted.byArchetypePair), 3);
});

test('pair labels are sorted (archetypeA <= archetypeB) and rows sorted by weightedMatches', () => {
  const body = buildMatchupProfiles(labs);
  for (const pair of body.profiles.all.byArchetypePair) {
    assert.ok(pair.archetypeA <= pair.archetypeB);
  }
  const wm = body.profiles.all.byArchetypePair.map(p => p.weightedMatches);
  assert.deepStrictEqual(
    wm,
    [...wm].sort((a, b) => b - a)
  );
});
