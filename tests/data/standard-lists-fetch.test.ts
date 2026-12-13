/**
 * The Lists tab reads the pipeline's standard-lists file and rejects a payload
 * it doesn't understand.
 */

import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';

import { dataClient } from '../../src/lib/data/client.ts';

import { fetchStandardLists } from '../../src/lib/data/standardLists.ts';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  dataClient.clearCache();
});

function serve(body: unknown, urls: string[] = []): void {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    urls.push(String(input));
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof globalThis.fetch;
}

test('an unreadable standard-lists file reads as missing', async () => {
  const urls: string[] = [];
  serve({ schemaVersion: 1, majors: ['2026-11-20, Regional'], credits: { abc: ['Regional', 1] } }, urls);
  assert.equal(await fetchStandardLists(), null);
  assert.match(urls[0], /standard-lists\.json$/);
});

test('a valid standard-lists file reads through', async () => {
  const body = {
    schemaVersion: 1,
    majors: ['2026-11-20, Regional'],
    credits: { abc: ['Regional', '2026-11-20', 'Riley', 1, 900, 'labs:1'] }
  };
  serve(body);
  assert.deepEqual(await fetchStandardLists(), body);
});
