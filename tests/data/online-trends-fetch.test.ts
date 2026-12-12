/**
 * Trends reads this week's report when the file has one, so it skips the
 * synonym database, which only the older card lists need.
 *
 * One scenario per file: the data client memoizes each path for five minutes.
 */

import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';

import { fetchOnlineTrendReport } from '../../src/lib/data/trends.ts';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

test('a trends file with a weekly report downloads nothing else', async () => {
  const body = {
    trendReport: { series: [] },
    cardTrends: { rising: [], falling: [] },
    weekly: { archetypes: [], movers: { rising: [], falling: [] } }
  };
  const urls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    urls.push(String(input));
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof globalThis.fetch;

  assert.deepEqual((await fetchOnlineTrendReport())?.weekly, body.weekly);
  assert.equal(urls.length, 1);
  assert.match(urls[0], /trends\.json$/);
});
