/**
 * Edge redirects for `/cards/:set/:number` (functions/cards/[set]/[number].ts).
 *
 * The route-graph properties themselves live in
 * tests/data/canonical-card-route.test.ts; this file covers the edge: that it
 * 301s only when a redirect is warranted, that it never 301s to a URL that would
 * 301 again, and that a missing, broken or slow route table serves the page.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createCardPage, mainPrinting } from '../../functions/cards/[set]/[number].ts';
import { RELEASE_CONTRACT_VERSION, RELEASE_SCOPES, type ReleaseManifest } from '../../shared/data/build/release.ts';
import {
  buildCanonicalRouteIndex,
  routeIndexFromJson,
  routeIndexToJson
} from '../../shared/data/canonicalCardRoute.ts';
import type { SynonymDatabase } from '../../shared/data/cardIdentity.ts';
import { SHARE_INDEX_KEY } from '../../shared/sharePictures.ts';
import { never } from '../__utils__/deferred.ts';

const ROUTES_KEY = 'assets/card-routes.json';
const MASTER_KEY = 'reports/Online - Last 14 Days/master.json';
const TABLE = JSON.stringify({ source: 'x', routes: { 'SUM::123': 'SVI/181', 'TWM::130': 'PRE/073' } });
const MASTER = JSON.stringify({ items: [{ uid: 'Dragapult ex::PRE::073' }, { uid: 'Dragapult ex::TWM::130' }] });
const FILES: Record<string, string> = {
  [ROUTES_KEY]: TABLE,
  [MASTER_KEY]: MASTER,
  'assets/card-prints.json': JSON.stringify({ 'Rare Candy::PAF::089': [] }),
  'reports/prices.json': JSON.stringify({ 'Pidgeot::DF::060': 1 })
};

type Read = (key: string) => string | null | Promise<string | null>;

/** A bucket that answers with `read`, and the keys it was asked for besides the share pictures'. */
function bucket(read: Read) {
  const reads: string[] = [];
  const REPORTS = {
    get: async (key: string) => {
      if (key !== SHARE_INDEX_KEY) {
        reads.push(key);
      }
      const text = await read(key);
      return text === null ? null : { text: async () => text };
    }
  };
  return { REPORTS, reads };
}

const published = (table: string) => bucket(key => (key === ROUTES_KEY ? table : (FILES[key] ?? null)));

async function visit(
  REPORTS: { get: ReturnType<typeof bucket>['REPORTS']['get'] },
  path: string,
  release: ReleaseManifest | null = null,
  waitUntil: (work: Promise<unknown>) => void = () => undefined
) {
  const [, , set, number] = path.split('?')[0].split('/');
  const response = await createCardPage(release)({
    request: new Request(`https://ciphermaniac.com${path}`),
    env: { REPORTS },
    params: { set, number },
    waitUntil,
    next: async () => new Response('<!--page--><!--/page-->')
  });
  const title = /<title>(.*) \| /.exec(await response.text())?.[1];
  return { status: response.status, location: response.headers.get('Location'), title };
}

const MAIN = { status: 301, location: 'https://ciphermaniac.com/cards/PRE/073', title: undefined };
const NAMED = 'Dragapult ex (TWM 130) play rate and decks';

const tick = () =>
  new Promise(resolve => {
    setImmediate(resolve);
  });

test('a variant printing 301s to its main page, whatever its spelling, and that page stays put', async () => {
  const { REPORTS } = published(TABLE);
  for (const path of ['/cards/TWM/130', '/cards/twm/0130', '/cards/%54wM/00130']) {
    assert.deepEqual(await visit(REPORTS, path), MAIN, path);
  }
  assert.equal((await visit(REPORTS, '/cards/PRE/073')).status, 200);
  assert.equal((await visit(REPORTS, '/cards/ZZZ/999')).status, 200);
});

test('a redirect keeps the query, so a shared link opens in its format', async () => {
  const { location } = await visit(published(TABLE).REPORTS, '/cards/TWM/130?scope=efg');
  assert.equal(location, 'https://ciphermaniac.com/cards/PRE/073?scope=efg');
});

test('a table whose target redirects again is not followed', async () => {
  for (const routes of [
    { 'TWM::130': 'PRE/073', 'PRE::73': 'TWM/130' },
    { 'TWM::130': 'TWM/130' },
    { 'TWM::130': 'TWM' },
    { 'TWM::130': 'A/B/C' },
    { 'TWM::130': 7 }
  ]) {
    const { REPORTS } = published(JSON.stringify({ routes }));
    assert.equal((await visit(REPORTS, '/cards/TWM/130')).title, NAMED, JSON.stringify(routes));
  }
});

test('the table read as text agrees with the index it was solved from', () => {
  const fixture = new URL('../fixtures/e2e/assets/card-synonyms.json', import.meta.url);
  const index = buildCanonicalRouteIndex(JSON.parse(readFileSync(fixture, 'utf8')) as SynonymDatabase);
  const table = { source: 'x', routes: routeIndexToJson(index) };
  assert.ok(index.size > 0);
  assert.deepEqual(routeIndexFromJson(table), index);
  for (const [key, route] of index) {
    const [set, number] = key.split('::');
    assert.equal(mainPrinting(JSON.stringify(table), set, number), `${route.set}/${route.number}`, key);
    assert.equal(mainPrinting(JSON.stringify(table), route.set, route.number), null, `${key} redirects again`);
  }
});

test('a missing or broken table serves the named page, never solves one, and is read again', async () => {
  for (const bad of [null, '{broken', '[]']) {
    let table: string | null = bad;
    const { REPORTS, reads } = bucket(key => (key === ROUTES_KEY ? table : (FILES[key] ?? null)));
    assert.equal((await visit(REPORTS, '/cards/TWM/130')).title, NAMED);
    assert.deepEqual(reads, Object.keys(FILES));
    table = TABLE;
    assert.deepEqual(await visit(REPORTS, '/cards/TWM/130'), MAIN);
  }
});

test('the redirect reads the deployed release, not a newer table staged beside it', async () => {
  const release = {
    contractVersion: RELEASE_CONTRACT_VERSION,
    releaseId: 'deployed',
    publishedAt: 'x',
    roots: Object.fromEntries(RELEASE_SCOPES.map(scope => [scope, `/releases/v1/${scope}/aaaaaaaaaaaa`])),
    events: {},
    dependencies: {}
  };
  const { REPORTS, reads } = bucket(key => (key === 'releases/v1/assets/aaaaaaaaaaaa/card-routes.json' ? TABLE : null));
  assert.deepEqual(await visit(REPORTS, '/cards/TWM/130', release as unknown as ReleaseManifest), MAIN);
  assert.ok(reads.every(key => /^releases\/v1\/[a-z]+\/a{12}\//.test(key)));
});

test('concurrent and later visits share one read of each file', async () => {
  const { REPORTS, reads } = published(TABLE);
  const visits = await Promise.all(Array.from({ length: 100 }, () => visit(REPORTS, '/cards/TWM/130')));
  visits.push(await visit(REPORTS, '/cards/TWM/130'));
  assert.ok(visits.every(({ location }) => location === MAIN.location));
  assert.deepEqual(reads, Object.keys(FILES));
});

test('a redirect goes out before the names are read, and the server stays to finish them', async () => {
  let finish = (_: string | null) => {};
  const { REPORTS } = bucket(key =>
    key === MASTER_KEY
      ? new Promise(resolve => {
          finish = resolve;
        })
      : (FILES[key] ?? null)
  );
  let working = 0;
  const waitUntil = (work: Promise<unknown>) => {
    working += 1;
    void work.then(() => {
      working -= 1;
    });
  };
  assert.deepEqual(await visit(REPORTS, '/cards/TWM/130', null, waitUntil), MAIN);
  await tick();
  assert.equal(working, 1);
  finish(MASTER);
  await tick();
  assert.equal(working, 0);
});

test('one half-second covers the redirect and the name, and a cut-off lookup is not an answer', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const slow = (ms: Record<string, number>) =>
    bucket(async key => {
      await new Promise<void>(resolve => {
        setTimeout(resolve, ms[key] ?? 0);
      });
      return FILES[key] ?? null;
    }).REPORTS;
  const pass = async (ms: number) => {
    await tick();
    t.mock.timers.tick(ms);
    await tick();
  };

  // The table alone takes too long: the page goes out plain at 500 ms, and redirects once it is known.
  const late = slow({ [ROUTES_KEY]: 750 });
  const first = visit(late, '/cards/TWM/130');
  await pass(500);
  assert.deepEqual(await first, { status: 200, location: null, title: 'TWM 130' });
  await pass(250);
  assert.deepEqual(await visit(late, '/cards/TWM/130'), MAIN);

  // An older card is named in the last of four files. They are read side by side, so each has the whole half second.
  const older = visit(slow(Object.fromEntries(Object.keys(FILES).map(key => [key, 400]))), '/cards/DF/60');
  await pass(400);
  await pass(100);
  assert.equal((await older).title, 'Pidgeot (DF 060) play rate and decks');

  // A redirect in time is still a redirect.
  const inTime = visit(slow({ [ROUTES_KEY]: 400 }), '/cards/TWM/130');
  await pass(400);
  assert.deepEqual(await inTime, MAIN);
});

test('a table read that never settles stops holding up later visits', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  let tables = 0;
  // The first read is a canceled request's I/O: it never settles.
  const { REPORTS } = bucket(key =>
    key === ROUTES_KEY && ++tables === 1 ? never() : key === ROUTES_KEY ? TABLE : null
  );
  const first = visit(REPORTS, '/cards/TWM/130');
  await tick();
  t.mock.timers.tick(500);
  assert.equal((await first).title, 'TWM 130');
  t.mock.timers.tick(4500);
  assert.deepEqual(await visit(REPORTS, '/cards/TWM/130'), MAIN);
});

test('an address with no card in it skips R2', async () => {
  const { REPORTS, reads } = published(TABLE);
  assert.equal((await visit(REPORTS, '/cards/%20/130')).status, 200);
  assert.deepEqual(reads, []);
});
