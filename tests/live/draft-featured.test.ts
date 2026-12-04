/**
 * The live poller pricing Draft's field after every round, so the Draft
 * function never prices a whole field on a request.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { publishField } from '../../.github/scripts/lib/draftFeatured.ts';
import { draftFeaturedKey, draftPlayersKey, readFeatured } from '../../shared/draft/files.ts';
import { priceField, seatsOf } from '../../shared/draft/sync.ts';
import type { LiveEvent } from '../../shared/live/types.ts';
import { FIXTURE, indexAt, RECORDS, roundOf } from '../__utils__/draft/stuttgart.ts';

const EVENT: LiveEvent = {
  slug: 'stuttgart-2027',
  name: 'Stuttgart Regional Championships',
  kind: 'regional',
  rk9Id: FIXTURE.index.rk9Id,
  pod: 2,
  firstDay: '2026-11-28',
  lastDay: '2026-11-29'
};

function memory() {
  const files = new Map<string, unknown>();
  const writes: string[] = [];
  return {
    files,
    writes,
    read: <T>(key: string) => Promise.resolve((files.get(key) as T | undefined) ?? null),
    write: (key: string, value: unknown) => {
      writes.push(key);
      files.set(key, JSON.parse(JSON.stringify(value)));
      return Promise.resolve();
    }
  };
}

const ROUND1 = `live/v1/${EVENT.slug}/r1.json`;
const INDEX = `live/v1/${EVENT.slug}/index.json`;

test('once a round and the players file are in, the poller prices the field after it, every time a round is written', async () => {
  const store = memory();
  store.files.set(draftPlayersKey(EVENT.slug), FIXTURE.players);
  assert.equal(await publishField(EVENT, store, 1), false, 'round 1 is not out');
  store.files.set(ROUND1, roundOf(1, false));
  store.files.set(INDEX, indexAt(1, false));
  assert.equal(await publishField(EVENT, store, 2), true);
  const field = readFeatured(store.files.get(draftFeaturedKey(EVENT.slug)));
  assert.deepEqual(field, { ...priceField(seatsOf(roundOf(1, false)), RECORDS), round: 1, complete: false, at: 2 });
  store.files.set(ROUND1, roundOf(1, true));
  store.files.set(INDEX, indexAt(1, true));
  assert.equal(await publishField(EVENT, store, 3), true);
  const after = readFeatured(store.files.get(draftFeaturedKey(EVENT.slug)));
  assert.equal(after?.complete, true);
  assert.equal(after?.field, field?.field);
  assert.notDeepEqual(after?.players, field?.players, 'round 1 results move the chances');
});

test('without the players file the field is not priced', async () => {
  const store = memory();
  store.files.set(ROUND1, roundOf(1, false));
  store.files.set(INDEX, indexAt(1, false));
  assert.equal(await publishField(EVENT, store, 1), false);
  assert.deepEqual(store.writes, []);
});
