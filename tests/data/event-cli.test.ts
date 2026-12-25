/**
 * tests/data/event-cli.test.ts
 * Event build CLI: validate-then-build, reject malformed records, rebuild the
 * catalog and the card indexes.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { PointerConflictError } from '../../shared/data/build/channel.ts';
import {
  buildFromFile,
  buildTournamentCatalog,
  publishEventArtifacts,
  publishLabsSource
} from '../../.github/scripts/event-cli.ts';

const fixturesDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'data-pipeline');
const labsPath = join(fixturesDir, 'labs-event.json');
const cliPath = fileURLToPath(new URL('../../.github/scripts/event-cli.ts', import.meta.url));

test('builds the full artifact set from a valid normalized event file', async () => {
  const artifacts = await buildFromFile({ input: labsPath, outDir: 'unused' });
  assert.ok(artifacts.has('master.json'));
  assert.ok(artifacts.has('archetypes/index.json'));
  assert.ok(artifacts.size >= 15);
});

test('a local build orders archetype cards with a card-types file', async t => {
  // A card-types entry for every card the event plays, typed as the report has
  // it, each with a standalone stage so the order counts as complete.
  const master = (await buildFromFile({ input: labsPath, outDir: 'unused' })).get('master.json') as {
    items: { set?: string; number?: string; category?: string }[];
  };
  const database = Object.fromEntries(
    master.items.map(item => [
      `${item.set}::${item.number}`,
      { cardType: (item.category ?? 'pokemon').split('/')[0], stage: 'basic' }
    ])
  );
  const cardTypes = join(tmpdir(), `event-cli-card-types-${process.pid}.json`);
  writeFileSync(cardTypes, JSON.stringify(database));
  t.after(() => rmSync(cardTypes, { force: true }));
  const artifacts = await buildFromFile({ input: labsPath, outDir: 'unused', cardTypes });
  const archetypeCards = [...artifacts].filter(([path]) => /^archetypes\/[^/]+\/cards\.json$/.test(path));
  assert.ok(archetypeCards.length > 0);
  for (const [, body] of archetypeCards) {
    assert.equal((body as { itemOrder?: string }).itemOrder, 'deck');
  }
});

test('rejects a malformed normalized event with collected errors (never publishes)', async () => {
  const bad = JSON.parse(readFileSync(labsPath, 'utf8')) as { decks: { participantId: string }[] };
  bad.decks[0].participantId = 'labs:0001:999';
  const badPath = join(tmpdir(), `event-cli-bad-${bad.decks.length}.json`);
  writeFileSync(badPath, JSON.stringify(bad));
  await assert.rejects(() => buildFromFile({ input: badPath, outDir: 'unused' }), /Invalid normalized event/);
});

const LABS_SOURCE = {
  labsCode: '0099',
  meta: { name: 'Src Event', date: '2026-07-01', players: 2, hasDay2: false },
  standings: [
    { tpId: 1, name: 'A', placement: 1, wins: 1, losses: 0, ties: 0, deckName: 'Gardevoir ex' },
    { tpId: 2, name: 'B', placement: 2, wins: 0, losses: 1, ties: 0, deckName: 'Charizard Pidgeot' }
  ],
  decklists: {
    '1': [{ name: 'Gardevoir ex', set: 'SVI', number: '86', count: 4, category: 'pokemon' }],
    '2': [{ name: 'Charizard ex', set: 'OBF', number: '125', count: 3, category: 'pokemon' }]
  },
  matches: [{ round: 1, phase: 1, table: 1, completed: true, p1Id: 1, p2Id: 2, winner: 1 }]
};

test('builds from a Labs source record (adapter runs before validation)', async () => {
  const srcPath = join(tmpdir(), 'event-cli-src.json');
  writeFileSync(srcPath, JSON.stringify(LABS_SOURCE));
  const artifacts = await buildFromFile({ input: srcPath, from: 'labs-source', outDir: 'unused' });
  assert.ok(artifacts.has('master.json'));
  assert.ok(artifacts.has('matches.json'));
});

/** An in-memory immutable event store with a conditional pending-events pointer. */
function memoryStore() {
  const bodies = new Map<string, string>();
  let pointer: { events?: Record<string, string>; updatedAt?: string } | null = null;
  let etag = '0';
  const store = {
    async get(key: string) {
      return bodies.get(key) ?? null;
    },
    async putIfAbsent(key: string, body: string) {
      if (bodies.has(key)) {
        throw new Error('conflict');
      }
      bodies.set(key, body);
    },
    async read() {
      return pointer ? { value: pointer, etag } : null;
    },
    async createIfAbsent(_key: string, value: typeof pointer) {
      if (pointer) {
        throw new PointerConflictError('pending-events.json');
      }
      pointer = value;
      etag = '1';
    },
    async writeIfMatch(_key: string, value: typeof pointer, expected: string) {
      if (expected !== etag) {
        throw new PointerConflictError('pending-events.json');
      }
      pointer = value;
      etag = String(Number(etag) + 1);
    }
  };
  return { bodies, store, pointer: () => pointer };
}

test('publishes immutable bodies before conditionally registering a pending event', async () => {
  const { bodies, store, pointer: currentPointer } = memoryStore();
  const artifacts = new Map<string, unknown>([
    ['master.json', { value: 1 }],
    ['decks.json', []]
  ]);
  const folder = '2026-01-01, Event';
  const bodiesFirst: typeof store = {
    ...store,
    async createIfAbsent(key, value) {
      assert.ok(
        [...bodies.keys()].some(body => body.endsWith('/_complete.json')),
        'registered before its bodies'
      );
      return store.createIfAbsent(key, value);
    }
  };
  const first = await publishEventArtifacts(bodiesFirst, folder, artifacts, '2026-09-12T00:00:00Z');
  assert.match(first, /^\/releases\/v1\/events\/2026-01-01, Event\/[a-f0-9]{12}$/);
  assert.ok(currentPointer());
  assert.equal(currentPointer()?.events?.[folder], first);
  assert.ok(bodies.has(`${first.slice(1)}/_complete.json`));
  const { size } = bodies;
  assert.equal(await publishEventArtifacts(store, folder, artifacts), first);
  assert.equal(bodies.size, size);
});

test('an unreadable card-types asset still publishes the event, without the deck-order marker', async () => {
  const { bodies, store } = memoryStore();
  const read = async <T>(key: string): Promise<T | null> => {
    if (key === 'assets/data/card-types.json') {
      throw new SyntaxError('Unexpected token < in JSON');
    }
    return key === 'assets/card-synonyms.json' ? ({ synonyms: {}, canonicals: {} } as T) : null;
  };

  const root = await publishLabsSource(LABS_SOURCE, read, store);

  const archetypeCards = [...bodies].filter(
    ([key]) => key.startsWith(root.slice(1)) && /\/archetypes\/[^/]+\/cards\.json$/.test(key)
  );
  assert.ok(archetypeCards.length > 0);
  for (const [, body] of archetypeCards) {
    assert.equal((JSON.parse(body) as { itemOrder?: string }).itemOrder, undefined);
  }
});

test('the build rejects --card-types with no path', () => {
  for (const tail of [['--card-types'], ['--card-types', '--from']]) {
    const run = spawnSync(
      process.execPath,
      ['--import', 'tsx', cliPath, 'build', '--input', labsPath, '--out-dir', tmpdir(), ...tail],
      { encoding: 'utf8' }
    );
    assert.notEqual(run.status, 0, tail.join(' '));
    assert.match(run.stderr, /--card-types needs a value/, tail.join(' '));
  }
});

test('a card-types entry with a numeric stage still publishes the event', async () => {
  const { bodies, store, pointer } = memoryStore();
  const cardTypes = { 'SVI::086': { cardType: 'pokemon', stage: 1 }, 'OBF::125': { cardType: 'pokemon', stage: 2 } };
  const read = async <T>(key: string): Promise<T | null> => {
    if (key === 'assets/data/card-types.json') {
      return cardTypes as T;
    }
    return key === 'assets/card-synonyms.json' ? ({ synonyms: {}, canonicals: {} } as T) : null;
  };

  const root = await publishLabsSource(LABS_SOURCE, read, store);

  assert.ok(bodies.has(`${root.slice(1)}/_complete.json`));
  assert.equal(pointer()?.events?.['2026-07-01, Src Event'], root);
});

test("a published event names each card by the print of its date, at that date's prices", async () => {
  const boss = (print: string) => `Boss's Orders::${print}`;
  const synonyms = {
    synonyms: Object.fromEntries(['BRS::132', 'PAL::172', 'PAL::248'].map(print => [boss(print), boss('MEG::114')])),
    canonicals: { "Boss's Orders": boss('MEG::114') },
    prints: { [boss('BRS::132')]: 0.44, [boss('PAL::172')]: 0.32, [boss('PAL::248')]: 11.18, [boss('MEG::114')]: 0.25 }
  };
  const card = (set: string, number: string) => ({ name: "Boss's Orders", set, number, count: 1, category: 'trainer' });
  const cases: Array<[date: string, prices: Record<string, number>, print: string]> = [
    ['2024-09-13', {}, 'BRS::132'],
    ['2025-09-13', {}, 'PAL::172'],
    // Out of reach that weekend, so the other legal print stands in.
    ['2025-09-13', { [boss('PAL::172')]: 50 }, 'PAL::248']
  ];
  for (const [date, prices, print] of cases) {
    const { bodies, store } = memoryStore();
    const source = {
      ...LABS_SOURCE,
      meta: { ...LABS_SOURCE.meta, date },
      decklists: { '1': [card('PAL', '248'), card('BRS', '132')], '2': [card('PAL', '172')] }
    };
    const files: Record<string, unknown> = {
      'assets/card-synonyms.json': synonyms,
      [`assets/print-prices/${date}.json`]: { prices }
    };
    const root = await publishLabsSource(source, async <T>(key: string) => (files[key] ?? null) as T | null, store);
    const master = JSON.parse(bodies.get(`${root.slice(1)}/master.json`) ?? '{}') as {
      canonicalizedAt?: string;
      items: { uid?: string; found: number }[];
    };
    assert.equal(master.canonicalizedAt, date);
    assert.deepEqual(
      master.items.map(item => [item.uid, item.found]),
      [[boss(print), 2]]
    );
  }
});

test('the catalog keeps each dated folder once, newest first then by name', () => {
  const out = buildTournamentCatalog([
    '2026-01-16, Regional Championship Toronto',
    // Undated folders (online window, snapshots, trends) are dropped.
    'Snapshots',
    'Trends - Last 30 Days',
    '2026-02-07, Regional Championship Sydney',
    '2026-02-07, Regional Championship Santiago',
    // Exact duplicate.
    '2026-01-16, Regional Championship Toronto'
  ]);
  assert.deepStrictEqual(out, [
    '2026-02-07, Regional Championship Santiago',
    '2026-02-07, Regional Championship Sydney',
    '2026-01-16, Regional Championship Toronto'
  ]);
});
