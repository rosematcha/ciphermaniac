/**
 * The players page's first-page preview. A top.json the table could not render is dropped, so
 * the page waits for the full index rather than painting broken rows.
 *
 * Each scenario needs its own file: the data client memoizes each path and the singleton has no
 * reset.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { fetchPlayerTop } from '../../src/lib/data/players.ts';
import { R2_ORIGIN } from '../../src/lib/constants.ts';

export const PREVIEW_ROW = {
  playerId: '1',
  name: 'Ash',
  eventCount: 3,
  wins: 5,
  losses: 2,
  day2s: 1,
  topCuts: 1,
  tournamentWins: 0
};

/** Register a test that serves `top` as top.json and expects no preview. */
export function previewDropped(title: string, top: unknown[]): void {
  test(title, async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) =>
      String(input).replace(R2_ORIGIN, '') === '/players/top.json'
        ? new Response(JSON.stringify(top), { status: 200, headers: { 'content-type': 'application/json' } })
        : new Response('missing', { status: 404 })) as typeof globalThis.fetch;
    try {
      assert.equal(await fetchPlayerTop(), null);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
}
