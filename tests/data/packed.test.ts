import assert from 'node:assert/strict';
import test from 'node:test';
import { brotliDecompressSync } from 'node:zlib';
import type { S3Client } from '@aws-sdk/client-s3';
import { packRoot, packRoots } from '../../.github/scripts/build-loop';
import { PACKED_RELEASE, packedPath } from '../../shared/data/build/packed';
import { createReleaseResolver } from '../../shared/releaseManifest';
import { createDataClient } from '../../src/lib/data/client';
import { resolvePathWith } from '../../src/lib/releaseClient';
import { withPrintOrder } from '../../src/utils/printings';

/** A bucket in memory that answers the few commands packing sends. */
function memoryBucket(files: Record<string, string | Uint8Array>) {
  const stored = files;
  const encodings: Record<string, string | undefined> = {};
  const send = async (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
    const { Key, Body, Prefix, ContentEncoding, CacheControl } = command.input as Record<string, string>;
    switch (command.constructor.name) {
      case 'PutObjectCommand':
        stored[Key] = Body;
        encodings[Key] = `${ContentEncoding}; ${CacheControl}`;
        return {};
      case 'ListObjectsV2Command':
        return {
          Contents: Object.keys(files)
            .filter(key => key.startsWith(Prefix))
            .map(key => ({ Key: key, ETag: '"e"', Size: files[key].length }))
        };
      default: {
        const body = stored[Key];
        if (body === undefined) {
          throw Object.assign(new Error('missing'), { name: 'NoSuchKey' });
        }
        return {
          Body: { transformToString: async () => String(body) }
        };
      }
    }
  };
  return { client: { send } as unknown as S3Client, encodings };
}

test('packing a root stores the same data beside each file browsers read whole, and touches no other', async () => {
  const lists = JSON.stringify({ decks: Array.from({ length: 500 }, (_, i) => [i, 'Pokémon']) });
  const files: Record<string, string | Uint8Array> = {
    'releases/v1/online/abc/lists.json': lists,
    'releases/v1/online/abc/archetypes/index.json': '[1]',
    'releases/v1/online/abc/archetypes/Dragapult/lists.json': '[2]',
    'releases/v1/online/abc/decks.json': '[3]'
  };
  const { client, encodings } = memoryBucket(files);

  assert.equal(await packRoot(client, 'bucket', '/releases/v1/online/abc'), 3);
  const twin = 'releases/v1/online/abc/_packed/1/lists.json';
  assert.match(encodings[twin] ?? '', /^br; .*immutable$/);
  assert.equal(brotliDecompressSync(files[twin] as Uint8Array).toString(), lists);
  assert.equal(files['releases/v1/online/abc/lists.json'], lists);
  assert.equal(files['releases/v1/online/abc/_packed/1/decks.json'], undefined);
  assert.equal(await packRoot(client, 'bucket', '/releases/v1/online/abc'), 0);
});

test('a release that stores no twins, or not all of them, sends browsers to the plain files', () => {
  const scopes = ['catalogs', 'online', 'trends', 'players', 'prices', 'snapshots', 'assets', 'formats'];
  const roots = Object.fromEntries(scopes.map(scope => [scope, `/releases/v1/${scope}/abc`]));
  const release = { contractVersion: 2, releaseId: 'r', publishedAt: '2026-01-01T00:00:00Z', roots, events: {} };
  const read = (dependencies: object) =>
    resolvePathWith(createReleaseResolver({ ...release, dependencies }), '/reports/prices.json');
  assert.equal(read({}), '/releases/v1/prices/abc/prices.json');
  assert.equal(read({ packing: '_packed/1/' }), '/releases/v1/prices/abc/_packed/1/prices.json');
});

test('browsers ask for the twin only where a release stores one', () => {
  assert.equal(packedPath('lists.json'), '_packed/1/lists.json');
  assert.equal(packedPath('expanded/cardUsage.json'), '_packed/1/expanded/cardUsage.json');
  assert.equal(packedPath('archetypes/Dragapult/lists.json'), '_packed/1/archetypes/Dragapult/lists.json');
  assert.equal(packedPath('archetypes/Dragapult/cards.json'), 'archetypes/Dragapult/cards.json');
  assert.equal(packedPath('1272/profile.json'), '1272/profile.json');
  assert.equal(packedPath('matches.json'), 'matches.json');
});

test('print prices stored in the synonym order fill the same strip', async () => {
  const slim = {
    synonyms: { 'A::PR::001': 'A::SVI::010', 'A::PAL::002': 'A::SVI::010', 'B::PAL::003': 'B::SVI::011' },
    canonicals: { A: 'A::SVI::010' },
    canonicalAt: { 'A::SVI::010': 1 }
  };
  const prints = { 'B::SVI::011': 2, 'A::PR::001': 0.5, 'A::SVI::010': null, 'A::PAL::002': 12.34, 'B::PAL::003': 1 };
  const root = 'releases/v1/assets/abc';
  const files: Record<string, string | Uint8Array> = {
    [`${root}/card-synonyms-slim.json`]: JSON.stringify(slim),
    [`${root}/card-prints.json`]: JSON.stringify({ prints })
  };
  await packRoot(memoryBucket(files).client, 'bucket', `/${root}`);
  const twin = brotliDecompressSync(files[`${root}/_packed/1/card-prints.json`] as Uint8Array).toString();
  const listed = (JSON.parse(twin) as { prints: (number | null)[] }).prints;
  assert.ok(Array.isArray(listed));
  assert.equal(JSON.stringify(withPrintOrder(slim, listed)), JSON.stringify(withPrintOrder(slim, prints)));
  // The whole database has its own prices, and no order for a list to follow.
  const whole = { synonyms: slim.synonyms, canonicals: slim.canonicals, prints };
  assert.deepEqual(withPrintOrder(whole, listed)?.prints, prints);
});

test('a run that stopped partway is finished by the next, without storing a twin twice', async () => {
  const root = 'releases/v1/trends/abc';
  const files: Record<string, string | Uint8Array> = {
    [`${root}/archive.json`]: '[1]',
    [`${root}/trends.json`]: '[2]'
  };
  const { client, encodings } = memoryBucket(files);
  const send = async (command: { input: { Key?: string } }) => {
    if (command.input.Key === `${root}/_packed/1/trends.json`) {
      throw new Error('refused');
    }
    return (client as unknown as { send(command: unknown): Promise<unknown> }).send(command);
  };
  await assert.rejects(packRoot({ send } as unknown as S3Client, 'bucket', `/${root}`));
  assert.equal(files[`${root}/_packed/1/_complete.json`], undefined);

  const first = [...Object.keys(encodings)];
  first.forEach(key => (files[key] = 'kept'));
  assert.equal(await packRoot(client, 'bucket', `/${root}`), 2);
  assert.ok(first.length > 0 && first.every(key => files[key] === 'kept'));
  assert.ok(files[`${root}/_packed/1/trends.json`] && files[`${root}/_packed/1/_complete.json`]);
});

test('a twin that is missing or unreadable gives way to the plain file', async () => {
  const asked: string[] = [];
  const client = createDataClient({
    baseUrl: '',
    resolvePath: path => path,
    fetch: async url => {
      asked.push(String(url));
      const body = { '/r/_packed/1/odd.json': '[1', '/r/odd.json': '[1]', '/r/gone.json': '[2]' }[String(url)];
      return new Response(body ?? '', { status: body ? 200 : 404 });
    }
  });
  assert.deepEqual(await client.fetchJson('/r/_packed/1/odd.json'), [1]);
  assert.deepEqual(await client.fetchJson('/r/_packed/1/gone.json'), [2]);
  assert.equal(await client.fetchJsonOptional('/r/_packed/1/never.json'), null);
  assert.equal(asked.length, 6);
});

test('the page of an event without decklists asks once', async () => {
  const files: Record<string, string | Uint8Array> = {
    'releases/v1/events/old/abc/master.json': '[1]',
    'releases/v1/events/new/abc/lists.json': '[2]'
  };
  const { client: bucket } = memoryBucket(files);
  await packRoot(bucket, 'bucket', '/releases/v1/events/old/abc');
  await packRoot(bucket, 'bucket', '/releases/v1/events/new/abc');
  const asked: string[] = [];
  const client = createDataClient({
    baseUrl: '',
    resolvePath: path => path,
    fetch: async url => {
      asked.push(String(url));
      const body = files[String(url).slice(1)];
      return new Response(typeof body === 'object' ? brotliDecompressSync(body) : body, { status: body ? 200 : 404 });
    }
  });
  assert.equal(await client.fetchJsonOptional('/releases/v1/events/old/abc/_packed/1/lists.json'), null);
  assert.deepEqual(await client.fetchJsonOptional('/releases/v1/events/new/abc/_packed/1/lists.json'), [2]);
  assert.equal(asked.length, 2);
});

test('a visitor offline with only the plain file gets it without a wait', async () => {
  const client = createDataClient({
    baseUrl: '',
    resolvePath: path => path,
    retryMs: [60_000],
    fetch: async url => {
      if (String(url).includes('_packed')) {
        throw new TypeError('Failed to fetch');
      }
      return new Response('[1]');
    }
  });
  assert.deepEqual(await client.fetchJson('/r/_packed/1/kept.json'), [1]);
});

test('one bad file costs only its own root, and the release keeps the addresses the served one uses', async t => {
  t.mock.method(console, 'error', () => {});
  const files: Record<string, string | Uint8Array> = {};
  const bucket = memoryBucket(files).client as unknown as { send(command: object): Promise<unknown> };
  const send = async (command: { input: { Key?: string } }) =>
    command.input.Key?.endsWith('/bad/trends.json') ? Promise.reject(new Error('refused')) : bucket.send(command);
  const roots = ['bad', 'b', 'c', 'd', 'e', 'f'].map(id => `/releases/v1/trends/${id}`);
  for (const root of roots) {
    files[`${root.slice(1)}/trends.json`] = '[1]';
  }
  const pack = (served: Record<string, string>, paths = roots) =>
    packRoots({ send } as unknown as S3Client, 'bucket', paths, served);
  assert.deepEqual(await pack({}), {});
  assert.deepEqual(await pack(PACKED_RELEASE), PACKED_RELEASE);
  assert.equal(Object.keys(files).filter(key => key.endsWith('_packed/1/trends.json')).length, 5);
  assert.deepEqual(await pack({}, roots.slice(1)), PACKED_RELEASE);
});

test('packing stops at its time limit', async () => {
  const { client, encodings } = memoryBucket({ 'releases/v1/trends/abc/trends.json': '[1]' });
  await assert.rejects(packRoot(client, 'bucket', '/releases/v1/trends/abc', Date.now() - 1), /out of time/);
  assert.deepEqual(encodings, {});
});
