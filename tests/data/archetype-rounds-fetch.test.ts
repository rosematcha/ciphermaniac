/**
 * The Matchups tab's rounds fetch: a malformed round is dropped, not trusted.
 *
 * One scenario per file: the data client memoizes each path and has no reset.
 */

import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';

import { fetchArchetypeRounds, parseRounds } from '../../src/lib/data/matchups.ts';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

test('rounds load from the archetype folder, keeping only readable rows', async () => {
  const payload = {
    schemaVersion: 1,
    opponents: ['Gardevoir', 7],
    rounds: [[0, 0, 1], [-1, 1, 2], [3, 2, 1], [4, 0, 4], [5, 0, 1, 2], [1.5, 0, 1], 'junk']
  };
  globalThis.fetch = (async (input: RequestInfo | URL) =>
    String(input).endsWith('/archetypes/Charizard%20ex/rounds.json')
      ? new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } })
      : new Response('missing', { status: 404 })) as typeof globalThis.fetch;

  assert.deepEqual(await fetchArchetypeRounds('Online - Last 14 Days', 'Charizard ex'), {
    schemaVersion: 1,
    opponents: ['Gardevoir', ''],
    rounds: [[0, 0, 1]]
  });
  assert.equal(parseRounds({ opponents: ['Gardevoir'], rounds: [[0, 1, 1]] }), null);
  assert.equal(parseRounds([]), null);
});
