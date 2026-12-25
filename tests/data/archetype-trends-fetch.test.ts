/**
 * The Matchups tab's backup file, one `trends.json` per archetype. Files
 * published before December 2026 also hold daily card counts.
 */

import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';

import { fetchArchetypeMatchupsOnline } from '../../src/lib/data/matchups.ts';
import { ONLINE_META_NAME } from '../../src/lib/constants.ts';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

const record = { opponent: 'Crustle', wins: 3, losses: 1, ties: 0, total: 4, winRate: 75 };
const older = { days: [{ date: '2026-11-17', totals: { all: 4 } }], cards: {} };

test('the matchups read from an older file and a new one, leaving a malformed record out', async () => {
  const bodies: Record<string, unknown> = {
    older: { ...older, matchups: { Crustle: record } },
    newer: { matchups: { Crustle: record, Bad: { opponent: 'Bad' } } },
    empty: older
  };
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const name = /\/archetypes\/([^/]+)\/trends\.json$/.exec(String(input))?.[1] ?? '';
    return new Response(JSON.stringify(bodies[name]), { headers: { 'content-type': 'application/json' } });
  }) as typeof globalThis.fetch;

  assert.deepEqual(await fetchArchetypeMatchupsOnline(ONLINE_META_NAME, 'older'), { Crustle: record });
  assert.deepEqual(await fetchArchetypeMatchupsOnline(ONLINE_META_NAME, 'newer'), { Crustle: record });
  assert.equal(await fetchArchetypeMatchupsOnline(ONLINE_META_NAME, 'empty'), null);
});
