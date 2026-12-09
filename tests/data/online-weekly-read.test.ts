/**
 * The home page reads only the weekly report from the trends file, and treats
 * a file without one as no report. One scenario per file: the data client
 * memoizes each path.
 */

import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';

import { fetchOnlineWeeklyReport } from '../../src/lib/data/trends.ts';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

test('the weekly report comes back on its own', async () => {
  const weekly = { archetypes: [], movers: { rising: [], falling: [] } };
  globalThis.fetch = (async () => Response.json({ trendReport: {}, weekly })) as typeof globalThis.fetch;
  assert.deepEqual(await fetchOnlineWeeklyReport(), weekly);
});
