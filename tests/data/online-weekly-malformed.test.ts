/**
 * A weekly report whose movers aren't lists reads as no report, so the home
 * page skips the movers instead of throwing. One scenario per file: the data
 * client memoizes each path.
 */

import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';

import { fetchOnlineWeeklyReport } from '../../src/lib/data/trends.ts';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

test('movers without rising and falling lists read as no weekly report', async () => {
  globalThis.fetch = (async () => Response.json({ weekly: { archetypes: [], movers: {} } })) as typeof globalThis.fetch;
  assert.equal(await fetchOnlineWeeklyReport(), null);
});
