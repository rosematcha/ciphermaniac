/**
 * The card archive and histories from published reports to a release: what a run
 * needs to read, and what a release carries when the next run fails.
 */
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

import { S3Client } from '@aws-sdk/client-s3';
import { main } from '../../.github/scripts/build-loop.ts';
import { ARCHIVE_FILES } from '../../.github/scripts/lib/build/capturedScope.ts';
import { inputFingerprint } from '../../.github/scripts/lib/build/provenance.ts';
import { putJson } from '../../.github/scripts/lib/r2.mjs';
import { buildFiles, loadReports } from '../../.github/scripts/run-archive.ts';
import type { ArchivePayload } from '../../shared/data/archive.ts';
import type { HistoryFile } from '../../shared/data/history.ts';

const MAJOR = '2026-11-15, Regional Championship C';
const MAJOR_ROOT = `releases/v1/events/${MAJOR}/aaaaaaaaaaaa`;
const ONLINE_ROOT = 'reports/Online - Last 14 Days';
const EFG_ROOT = 'reports/Formats/efg';
const SCOPES = ['online', 'trends', 'players', 'prices', 'catalogs', 'snapshots', 'assets'];

const row = (number: string, found: number) => ({ name: 'Raichu', set: 'PAF', number, found, pct: found });

/** A report of ten decks: six play Raichu 019, five its other print, and one of those both. */
function publishedReport(root: string, lists = true): Record<string, unknown> {
  const plays = [[0, 2], [0, 2], [0, 2], [0, 2], [0, 2], [0, 1, 1, 1], [1, 1], [1, 1], [1, 1], [1, 1]]; // prettier-ignore
  return {
    [`${root}/master.json`]: { deckTotal: 10, canonicalizedAt: 'then', items: [row('019', 6), row('132', 5)] },
    [`${root}/archetypes/index.json`]: [{ name: 'Raichu', label: 'Raichu', deckCount: 10 }],
    ...(lists && {
      [`${root}/lists.json`]: {
        schemaVersion: 1,
        tags: [],
        archetypes: ['Raichu'],
        events: [],
        cards: ['019', '132'].map(number => ['Raichu', 'PAF', number, 'pokemon']),
        decks: plays.map((pairs, index) => [`P${index}`, '', index + 1, 0, 0, 0, pairs])
      }
    })
  };
}

/** A bucket with one major, the online report and EFG published. */
function bucket(): Record<string, unknown> {
  const roots = Object.fromEntries(SCOPES.map(scope => [scope, `/releases/v1/${scope}/aaaaaaaaaaaa`]));
  return {
    'current.json': { releaseId: 'live', manifest: '/releases/v1/manifests/live.json' },
    'releases/v1/manifests/live.json': {
      contractVersion: 2,
      releaseId: 'live',
      publishedAt: '2026-12-22T00:00:00Z',
      roots,
      events: { [MAJOR]: `/${MAJOR_ROOT}` },
      dependencies: {}
    },
    'assets/card-synonyms.json': {
      synonyms: { 'Raichu::PAF::132': 'Raichu::PAF::019' },
      canonicals: { Raichu: 'Raichu::PAF::019' }
    },
    'reports/Formats/index.json': { generatedAt: '', formats: [{ id: 'efg', label: 'EFG' }] },
    ...publishedReport(MAJOR_ROOT, false),
    ...publishedReport(ONLINE_ROOT),
    ...publishedReport(EFG_ROOT),
    [`${MAJOR_ROOT}/archetypes/raichu/cards.json`]: { items: [] }
  };
}

const reader =
  (files: Record<string, unknown>) =>
  async <T>(key: string): Promise<T | null> =>
    (files[key] as T) ?? null;

test('a missing file of a published report fails the run; a format never published is left out', async () => {
  const { formats } = await loadReports(reader(bucket()));
  assert.deepEqual(formats.map(({ key }) => key).sort(), ['Online - Last 14 Days', 'format:efg']);
  for (const key of [
    `${MAJOR_ROOT}/master.json`,
    `${MAJOR_ROOT}/archetypes/index.json`,
    `${EFG_ROOT}/master.json`,
    `${EFG_ROOT}/lists.json`,
    `${ONLINE_ROOT}/archetypes/index.json`,
    'reports/Formats/index.json'
  ]) {
    const files = bucket();
    delete files[key];
    await assert.rejects(loadReports(reader(files)), new RegExp(`${key} is missing`), key);
  }
});

test('two prints joined since a report was built count each of its decks once', async () => {
  const { majors, formats } = await loadReports(reader(bucket()));
  const found = [...formats, ...majors].map(({ cards }) => cards.map(({ number, found: decks }) => [number, decks]));
  // The lists say ten decks. A major is read without them, so its larger print stands.
  assert.deepEqual(found, [[['019', 10]], [['019', 10]], [['019', 6]]]);
});

const TRENDS = 'reports/Trends - Last 30 Days/';
const NO_ANSWER = Symbol('a request that is never answered');

/** An R2 stand-in. A pattern in `faults` fails every request it matches, written `GetObjectCommand reports/x.json`. */
function fakeR2(files: Record<string, unknown>) {
  const stored = new Map(Object.entries(files).map(([key, value]) => [key, JSON.stringify(value)]));
  const faults = new Map<string, Error | typeof NO_ANSWER>();
  const describe = (key: string) => ({ Key: key, ETag: `"${stored.get(key)}"`, Size: stored.get(key)?.length });
  const found = (key: string) => {
    const body = stored.get(key);
    if (body === undefined) {
      throw Object.assign(new Error('missing'), { name: 'NoSuchKey', $metadata: { httpStatusCode: 404 } });
    }
    return { ...describe(key), Body: { transformToString: async () => body } };
  };
  const answers: Record<string, (input: Record<string, string>) => unknown> = {
    GetObjectCommand: ({ Key }) => found(Key),
    HeadObjectCommand: ({ Key }) => found(Key),
    PutObjectCommand: ({ Key, Body }) => stored.set(Key, Body),
    CopyObjectCommand: ({ Key, CopySource }) =>
      stored.set(Key, stored.get(decodeURIComponent(CopySource.slice('bucket/'.length)))!),
    ListObjectsV2Command: ({ Prefix, StartAfter = '' }) => ({
      Contents: [...stored.keys()].filter(key => key.startsWith(Prefix) && key > StartAfter).sort().map(describe) // prettier-ignore
    })
  };
  const send = async (
    command: { constructor: { name: string }; input: Record<string, string> },
    options?: { abortSignal?: AbortSignal }
  ) => {
    const request = `${command.constructor.name} ${command.input.Key ?? command.input.Prefix}`;
    const fault = [...faults].find(([pattern]) => new RegExp(pattern).test(request))?.[1];
    if (fault === NO_ANSWER) {
      await new Promise((_, reject) => {
        options?.abortSignal?.addEventListener('abort', () => reject(new Error('Request aborted')));
      });
    } else if (fault) {
      throw fault;
    }
    return answers[command.constructor.name](command.input);
  };
  return { client: { send } as unknown as S3Client, stored, faults };
}

/** Everything a release needs besides the archive. */
function requiredFiles(): Record<string, unknown> {
  const files = bucket();
  const { events } = files['releases/v1/manifests/live.json'] as { events: Record<string, string> };
  return {
    ...files,
    'build/v1/producers/majors.json': { status: 'complete', inputs: inputFingerprint(events), revision: '' },
    [`${MAJOR_ROOT}/_complete.json`]: { generation: 'aaaaaaaaaaaa', objectCount: 3 },
    [`${MAJOR_ROOT}/decks.json`]: [],
    [`${MAJOR_ROOT}/meta.json`]: {},
    [`${ONLINE_ROOT}/meta.json`]: {},
    [`${ONLINE_ROOT}/cardUsage.json`]: {},
    [`${ONLINE_ROOT}/decks/index.json`]: {},
    [`${TRENDS}meta.json`]: {},
    'reports/majors-trends.json': {},
    'reports/prices.json': {},
    'assets/data/card-types.json': {},
    'players/_manifest.json': { players: {} },
    'players/index.json': [],
    'players/index-slim.json': []
  };
}

test(
  'a release carries the last whole archive, and one that cannot be read never holds it back',
  { timeout: 10_000 },
  async t => {
    // An open socket, which is what a request that is never answered leaves behind.
    const socket = setInterval(() => {}, 1000);
    t.after(() => clearInterval(socket));
    const { client, stored, faults } = fakeR2(requiredFiles());
    const patience = AbortSignal.timeout.bind(AbortSignal);
    t.mock.method(AbortSignal, 'timeout', () => patience(20));
    t.mock.method(S3Client.prototype, 'send', client.send);
    const report = t.mock.method(console, 'error', () => {});
    const env = join(await mkdtemp(join(tmpdir(), 'release-')), 'env');
    process.chdir(dirname(env));
    process.argv.push('--write', '--emit-roots', 'roots.json');
    for (const name of ['R2_BUCKET_NAME', 'R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY']) {
      process.env[name] = 'bucket';
    }

    /** Publishes a day's trends, makes the result live, and returns the archive it carries. */
    let day = 0;
    const publish = async () => {
      stored.set(`${TRENDS}trends.json`, JSON.stringify({ day: ++day }));
      await writeFile(env, '');
      process.env.GITHUB_ENV = env;
      await main();
      const { trends, online } = JSON.parse(await readFile('roots.json', 'utf8'));
      const live = JSON.parse(stored.get('releases/v1/manifests/live.json')!);
      live.roots.trends = trends;
      stored.set('releases/v1/manifests/live.json', JSON.stringify(live));
      const root = `${trends.slice(1)}/`;
      assert.ok(stored.has(`${root}_complete.json`), 'only a complete release is named');
      const names = [...stored.keys()].filter(key => key.startsWith(root)).map(key => key.slice(root.length));
      const read = (name: string) => JSON.parse(stored.get(root + name)!);
      assert.deepEqual(read('trends.json'), { day }, 'the required data moved forward');
      const extras = names.filter(name => /^archive|^history\//.test(name));
      return {
        root,
        online: [...stored.keys()]
          .filter(key => key.startsWith(`${online.slice(1)}/`) && !key.includes('/_packed/'))
          .map(key => key.split('/').at(-1)),
        files: Object.fromEntries(extras.map(name => [name, read(name)])),
        red: (await readFile(env, 'utf8')).includes('EXTRAS_STALE=true')
      };
    };
    const refused = Object.assign(new Error('refused'), { $metadata: { httpStatusCode: 403 } });

    assert.deepEqual((await publish()).files, {}, 'nothing built yet');
    const first = { 'archive.json': { run: 1 }, 'history/PAF.json': { run: 1 }, 'history/OLD.json': { run: 1 } };
    await putJson(client, 'bucket', ARCHIVE_FILES, first);
    assert.deepEqual((await publish()).files, first);

    // A build that fails to write leaves the last one; the next leaves out a set that has gone.
    const second = { 'archive.json': { run: 2 }, 'history/PAF.json': { run: 2 } };
    faults.set(ARCHIVE_FILES, refused);
    await assert.rejects(putJson(client, 'bucket', ARCHIVE_FILES, second), /refused/);
    faults.clear();
    assert.deepEqual((await publish()).files, first);
    await putJson(client, 'bucket', ARCHIVE_FILES, second);
    const good = await publish();
    assert.deepEqual([good.files, good.red], [second, false]);
    assert.equal(report.mock.callCount(), 0);

    const breaks: Record<string, () => unknown> = {
      refused: () => faults.set(ARCHIVE_FILES, refused),
      stalled: () => faults.set(ARCHIVE_FILES, NO_ANSWER),
      corrupt: () => stored.set(ARCHIVE_FILES, '{"archive.json":'),
      'not a set of files': () => stored.set(ARCHIVE_FILES, '["archive.json"]'),
      'one file refused as it is written': () => {
        stored.set(ARCHIVE_FILES, JSON.stringify({ ...second, 'archive.json': { run: 3 } }));
        faults.set('^PutObjectCommand .*/history/PAF.json$', refused);
      },
      'one file stalled as it is written': () => faults.set('^PutObjectCommand .*/history/PAF.json$', NO_ANSWER)
    };
    let served = good.root;
    for (const [name, breakIt] of Object.entries(breaks)) {
      faults.clear();
      breakIt();
      const { files, red, root } = await publish();
      assert.deepEqual([files, red], [second, true], name);
      served = root;
    }
    faults.set(served, NO_ANSWER);
    const without = await publish();
    assert.deepEqual([without.files, without.red], [{}, true], 'the served ones cannot be listed either');

    faults.clear();
    assert.equal((await publish()).red, false);
    faults.set('/history/PAF.json$', refused);
    const unwritten = await publish();
    assert.deepEqual([unwritten.files, unwritten.red], [{}, true], 'none can be written');

    // Nor do the small files the online report has per deck.
    faults.clear();
    const { online } = await publish();
    for (const file of ['matchups', 'lists']) {
      stored.set(`${ONLINE_ROOT}/archetypes/Raichu/${file}.json`, '{}');
    }
    faults.set('^CopyObjectCommand .*/archetypes/Raichu/lists.json$', refused);
    const plain = await publish();
    assert.deepEqual([plain.online.sort(), plain.red], [online.sort(), true], 'all but the deck files');
    faults.clear();
    const full = await publish();
    assert.deepEqual([full.online.length, full.red], [online.length + 2, false]);
  }
);

test('a run builds the archive and a history file per set', async () => {
  const files = await buildFiles(reader(bucket()));
  assert.deepEqual(Object.keys(files), ['archive.json', 'history/PAF.json', 'history/decks.json']);
  assert.equal((files['archive.json'] as ArchivePayload).cards.length, 1);
  assert.deepEqual((files['history/PAF.json'] as HistoryFile).entries['019'].majors, [[0, 6]]);
});
