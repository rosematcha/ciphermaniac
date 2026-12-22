import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { dataClient } from '../../src/lib/data/client.ts';
import { preloadRoute } from '../../src/lib/bootPreload.ts';
import { ONLINE_META_NAME } from '../../src/lib/constants.ts';
import { adoptScope } from '../../src/lib/scopeUrl.ts';

/** The files a boot preload asks for, by path below the data origin. */
function requests(t: TestContext, stored: string | null = null): string[] {
  dataClient.clearCache();
  const requested: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    requested.push(decodeURIComponent(new URL(String(input)).pathname));
    return new Response(null, { status: 404 });
  });
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: (key: string) => (key === 'cm:lastSeen' ? String(Date.now()) : stored) }
  });
  t.after(() => Reflect.deleteProperty(globalThis, 'localStorage'));
  return requested;
}

async function settle(): Promise<void> {
  await new Promise(resolve => {
    setImmediate(resolve);
  });
}

test('a cold card page starts its scope and card data at boot', async t => {
  const requested = requests(t);
  preloadRoute('/cards/meg/114', '');
  await settle();
  for (const file of ['master.json', 'cardUsage.json', 'prices.json', 'card-synonyms-slim.json']) {
    assert.ok(
      requested.some(path => path.endsWith(`/${file}`)),
      `${file} was not requested: ${requested.join(', ')}`
    );
  }
});

test('a cold archetype page starts its report, index, trends and prices at boot', async t => {
  const requested = requests(t);
  preloadRoute('/archetypes/Dragapult%20ex', '');
  await settle();
  assert.ok(requested.some(path => path.includes('/archetypes/Dragapult ex/')));
  assert.ok(requested.some(path => path.endsWith('/archetypes/index.json')));
  assert.ok(requested.some(path => path.endsWith('/prices-meta.json')));
});

test('a cold Matchups link starts its table, and leaves the figures above it for later', async t => {
  const requested = requests(t);
  preloadRoute('/archetypes/Dragapult%20ex', '?tab=matchups');
  await settle();
  const starts = (file: string) => requested.some(path => path.endsWith(file));
  assert.ok(starts('/archetypes/Dragapult ex/matchups.json') && starts('/archetypes/index.json'), requested.join(', '));
  assert.ok(!starts('/prices-meta.json') && !starts('/trends.json'), requested.join(', '));
  preloadRoute('/archetypes/Gardevoir', '');
  await settle();
  assert.ok(!starts('/archetypes/Gardevoir/matchups.json'), 'only Matchups asks for it');
});

test('a hovered archetype link never reads a report its scope may lack', async t => {
  // A missing release body reloads the page; an old deck in a player's history can be missing.
  adoptScope(ONLINE_META_NAME);
  const requested = requests(t);
  preloadRoute('/archetypes/old_deck', '', 'preload');
  await settle();
  assert.ok(!requested.some(path => path.includes('/archetypes/old_deck/')), requested.join(', '));
  preloadRoute('/archetypes/old_deck', '', 'navigate');
  await settle();
  assert.ok(
    requested.some(path => path.includes('/archetypes/old_deck/')),
    requested.join(', ')
  );
});

test('scope data waits for the page when the scope is not known up front', async t => {
  for (const [stored, search] of [
    [null, '?scope=2026-10-31-regional-championship-gdansk'],
    [null, '?tour=2026-06-12%2C%20International%20Championship%20New%20Orleans'],
    ['2026-06-12, International Championship New Orleans', '']
  ] as const) {
    const requested = requests(t, stored);
    preloadRoute('/cards/MEG/114', search);
    await settle();
    assert.ok(!requested.some(path => path.endsWith('/master.json')), `${stored ?? search}: ${requested.join(', ')}`);
    assert.ok(requested.some(path => path.endsWith('/prices.json')));
    t.mock.restoreAll();
  }
});

test('the cards and archetypes indexes start their scope data at boot', async t => {
  const requested = requests(t);
  preloadRoute('/cards/', '');
  preloadRoute('/archetypes', '');
  await settle();
  for (const file of ['master.json', 'prices-meta.json', 'archetypes/index.json']) {
    assert.ok(
      requested.some(path => path.endsWith(`/${file}`)),
      `${file} was not requested: ${requested.join(', ')}`
    );
  }
});

test('the trends page starts the source its toggle remembers, and the price movers', async t => {
  for (const [stored, file, other] of [
    [null, 'trends.json', 'majors-trends.json'],
    ['majors', 'majors-trends.json', '/trends.json']
  ] as const) {
    const requested = requests(t, stored);
    preloadRoute('/trends', '');
    await settle();
    assert.ok(
      requested.some(path => path.endsWith(`/${file}`)),
      `${stored}: ${requested.join(', ')}`
    );
    assert.ok(requested.some(path => path.endsWith('/price-movers.json')));
    assert.ok(!requested.some(path => path.endsWith(other)), `${stored}: ${requested.join(', ')}`);
    t.mock.restoreAll();
  }
});

test('blocked storage still starts the default trends source', async t => {
  const requested = requests(t);
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    get: () => {
      throw new DOMException('blocked', 'SecurityError');
    }
  });
  preloadRoute('/trends', '');
  await settle();
  assert.ok(
    requested.some(path => path.endsWith('/trends.json')),
    requested.join(', ')
  );
  assert.ok(requested.some(path => path.endsWith('/price-movers.json')));
});

test('a cold player profile starts its profile at boot, and compare starts nothing', async t => {
  const requested = requests(t);
  preloadRoute('/players/12', '');
  await settle();
  assert.deepEqual(requested, ['/players/12/profile.json']);
  requested.length = 0;
  preloadRoute('/players/compare', '?ids=1,2');
  await settle();
  assert.deepEqual(requested, []);
});

test('other routes and malformed paths start nothing and never throw', async t => {
  const requested = requests(t);
  for (const path of [
    '/',
    '/tools',
    '/players/compare',
    '/players/Compare',
    '/cards/MEG/114/extra',
    '/trends/extra',
    '/archetypes/%E0%A4%A'
  ]) {
    preloadRoute(path, '');
  }
  await settle();
  assert.deepEqual(requested, []);
});

test('a cold players page starts its first page and its index at boot', async t => {
  const requested = requests(t);
  preloadRoute('/players', '');
  await settle();
  assert.ok(requested.some(path => path.endsWith('/players/top.json')));
  assert.ok(requested.some(path => path.endsWith('/players/index-slim.json')));
});

test('an in-app visit to the players page starts only its first page, not the megabyte index', async t => {
  const requested = requests(t);
  preloadRoute('/players', '', 'preload');
  await settle();
  assert.ok(requested.some(path => path.endsWith('/players/top.json')));
  assert.ok(!requested.some(path => path.endsWith('/players/index-slim.json')));
});

test('a custom player ranking skips the default preview', async t => {
  const requested = requests(t);
  preloadRoute('/players', '?page=2');
  await settle();
  assert.ok(requested.some(path => path.endsWith('/players/index-slim.json')));
  assert.ok(!requested.some(path => path.endsWith('/players/top.json')));
});
