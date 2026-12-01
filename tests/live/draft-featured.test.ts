/**
 * The live poller choosing Draft's featured players once round 1 is out, so
 * the Draft function never prices a whole field on a request.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { publishFeatured } from '../../.github/scripts/lib/draftFeatured.ts';
import { draftFeaturedKey, draftPlayersKey, readFeatured } from '../../shared/draft/files.ts';
import { chooseFeatured, seatsOf } from '../../shared/draft/sync.ts';
import type { LiveEvent } from '../../shared/live/types.ts';
import { FIXTURE, PLAYER_ROWS, RECORDS, roundOf } from '../__utils__/draft/stuttgart.ts';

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

test('once round 1 and the players file are in, the poller publishes the featured players, once', async () => {
  const store = memory();
  store.files.set(draftPlayersKey(EVENT.slug), FIXTURE.players);
  assert.equal(await publishFeatured(EVENT, store), false, 'round 1 is not out');
  store.files.set(`live/v1/${EVENT.slug}/r1.json`, roundOf(1, false));
  assert.equal(await publishFeatured(EVENT, store), true);
  const featured = readFeatured(store.files.get(draftFeaturedKey(EVENT.slug)));
  assert.deepEqual(featured, chooseFeatured(seatsOf(roundOf(1, false)), RECORDS));
  assert.equal(featured?.players.length, PLAYER_ROWS);
  assert.equal(await publishFeatured(EVENT, store), true);
  assert.deepEqual(store.writes, [draftFeaturedKey(EVENT.slug)]);
});

test('without the players file nobody is featured yet', async () => {
  const store = memory();
  store.files.set(`live/v1/${EVENT.slug}/r1.json`, roundOf(1, false));
  assert.equal(await publishFeatured(EVENT, store), false);
  assert.deepEqual(store.writes, []);
});
