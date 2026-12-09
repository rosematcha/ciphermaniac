/**
 * The home page reads the newest majors' winners from winners.json and keeps
 * only entries with a player name. One scenario per file: the data client
 * memoizes each path.
 */

import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';

import { fetchMajorWinners } from '../../src/lib/data/reports.ts';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

test('winners keeps named winners, with or without a deck', async () => {
  const body = {
    'Las Vegas': { player: 'Evan Kirkpatrick', deck: 'Basic Box' },
    Stuttgart: { player: 'Leander Andreichuk', deck: null },
    Broken: { deck: 'Slowking' },
    'Not a record': 'Dragapult'
  };
  globalThis.fetch = (async () => Response.json(body)) as typeof globalThis.fetch;
  assert.deepEqual(await fetchMajorWinners(), {
    'Las Vegas': { player: 'Evan Kirkpatrick', deck: 'Basic Box' },
    Stuttgart: { player: 'Leander Andreichuk', deck: null }
  });
});
