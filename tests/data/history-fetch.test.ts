import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';

import { dataClient } from '../../src/lib/data/client.ts';
import { fetchCardHistory, fetchDeckHistory } from '../../src/lib/data/history.ts';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  dataClient.clearCache();
});

const entry = { majors: [[0, 12]], rows: [] };
const file = {
  schemaVersion: 1,
  events: [['2026-11-01, Regional A', 900]],
  entries: { '086': entry, gardevoir: entry }
};

function serve(status: number): string[] {
  const urls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    urls.push(String(input));
    return new Response(JSON.stringify(file), { status, headers: { 'content-type': 'application/json' } });
  }) as typeof globalThis.fetch;
  return urls;
}

test('a card reads its set’s file and a deck the decks’, in any letter case', async () => {
  const urls = serve(200);
  assert.deepEqual((await fetchCardHistory('Gardevoir ex::SVI::086'))?.entry, entry);
  assert.deepEqual((await fetchDeckHistory('Gardevoir'))?.id, 'gardevoir');
  assert.equal(await fetchCardHistory('Ralts::SVI::084'), null);
  assert.match(urls[0], /history\/SVI\.json$/);
  assert.match(urls[1], /history\/decks\.json$/);
});

test('a release without the files has no history', async () => {
  serve(404);
  assert.equal(await fetchCardHistory('Gardevoir ex::SVI::086'), null);
  assert.equal(await fetchCardHistory('Basic Energy'), null);
});
