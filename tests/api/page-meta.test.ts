/** The titles and preview tags in served HTML: shared/pageMeta.ts and the Functions that use it. */

import assert from 'node:assert/strict';
import test from 'node:test';
import { load } from 'cheerio';
import { onRequest as archetype } from '../../functions/archetypes/[slug].ts';
import { onRequest as card } from '../../functions/cards/[set]/[number].ts';
import { onRequest as live } from '../../functions/live/[[path]].ts';
import { createPlayerPage } from '../../functions/players/[id].ts';
import { never } from '../__utils__/deferred.ts';
import { playerRouteShard } from '../../shared/playerObjectRoutes.ts';
import { type PageMeta, staticPage, withPageMeta } from '../../shared/pageMeta.ts';

const fileFor = (path: string) =>
  withPageMeta('<head><!--page--><!--/page--></head><div id="root"></div>', staticPage(path));
const SHELL = fileFor('/');
const ONLINE = 'reports/Online - Last 14 Days';
const MASTER = `${ONLINE}/master.json`;
const DECKS = `${ONLINE}/archetypes/index.json`;
const shardOf = (id: string) => `players/_routes/${playerRouteShard(`${id}/profile.json`)}.json`;

const FILES: Record<string, unknown> = {
  'assets/card-routes.json': { source: 'x', routes: { 'TWM::130': 'PRE/073' } },
  [MASTER]: { items: [{ uid: "N's Plan::BLK::083" }, { uid: 'The "Real" One::BLK::084' }] },
  'assets/card-prints.json': { prints: { 'Iono::SVP::124': 1.5 } },
  'reports/prices.json': { cardPrices: { 'Arven & <b>Friends</b>::SVI::166': { price: 1 } } },
  [DECKS]: [{ name: "N's_Zoroark", label: "N's Zoroark" }],
  [shardOf('999')]: { '999/profile.json': '/players/999/profile.json' },
  [shardOf('1')]: {},
  'share-pictures/index.json': { 'cards/BLK_083': 'aaaaaaaaaa', 'decks/lost_box': 'bbbbbbbbbb' },
  'players/999/profile.json': { name: 'Zoë $& Player' }
};

/** A file's text: a string as it is, anything else as JSON. */
const body = (file: unknown) => (typeof file === 'string' ? file : JSON.stringify(file));

function bucket(files: Record<string, unknown> = FILES) {
  return {
    get: async (key: string) => (key in files ? { text: async () => body(files[key]) } : null)
  } as unknown as R2Bucket;
}

type Handler = (context: never) => Promise<Response>;
interface Visit {
  REPORTS?: R2Bucket;
  origin?: string;
  file?: string;
}

async function visit(
  handler: Handler,
  address: string,
  params: Record<string, string>,
  { REPORTS = bucket(), origin = 'https://ciphermaniac.com', file = SHELL }: Visit = {}
) {
  const request = new Request(origin + address, { headers: { 'If-None-Match': '"shell"' } });
  const response = await handler({
    request,
    env: { REPORTS },
    params,
    waitUntil: () => undefined,
    // As Pages does: the visitor's own request, ETag and all, unless it is given an address.
    next: async (url?: string) =>
      (url ? new Request(url) : request).headers.has('If-None-Match') && file === SHELL
        ? new Response(null, { status: 304 })
        : new Response(file, { headers: { 'Content-Length': '1', ETag: '"shell"', 'Cache-Control': 'max-age=21600' } })
  } as never);
  const $ = load(await response.text());
  return {
    status: response.status,
    headers: response.headers,
    title: $('title').text(),
    preview: $('meta[property="og:title"]').attr('content'),
    description: $('meta[name=description]').attr('content'),
    image: $('meta[property="og:image"]').attr('content'),
    canonical: $('link[rel=canonical]').attr('href'),
    noindex: $('meta[name=robots]').attr('content') === 'noindex'
  };
}

const visitCard = (set: string, number: string, query = '', options: Visit = {}) =>
  visit(card as Handler, `/cards/${set}/${number}${query}`, { set, number }, options);
const visitDeck = (slug: string, query = '', options: Visit = {}) =>
  visit(archetype as Handler, `/archetypes/${slug}${query}`, { slug }, options);
const visitPlayer = (id: string, options: Visit = {}) =>
  visit(createPlayerPage(null) as Handler, `/players/${id}`, { id }, options);

/** A page the server can't name is a plain, indexable 200 that claims no address and no other page's tags. */
function assertUnnamed(page: Awaited<ReturnType<typeof visit>>, title: string) {
  assert.deepEqual(
    [page.status, page.title, page.description, page.canonical, page.noindex],
    [200, `${title} | Ciphermaniac`, undefined, undefined, false]
  );
}

test('a card in the online meta names itself and its one address, whatever the spelling or scope', async () => {
  for (const [set, number, query] of [
    ['BLK', '083', ''],
    ['blk', '83', ''],
    ['BLK', '0083', ''],
    ['%42LK', '083', '?scope=efg']
  ]) {
    const page = await visitCard(set, number, query);
    assert.equal(page.status, 200);
    assert.equal(page.title, "N's Plan (BLK 083) play rate and decks | Ciphermaniac");
    assert.equal(page.preview, "N's Plan (BLK 083) play rate and decks");
    assert.equal(page.canonical, 'https://ciphermaniac.com/cards/BLK/083');
  }
  assert.match((await visitCard('BLK', '84')).title, /^The "Real" One \(BLK 084\)/);
});

test('a card out of the online meta is named, and points at no address', async () => {
  const priced = await visitCard('SVI', '166');
  assert.equal(priced.title, 'Arven & <b>Friends</b> (SVI 166) play rate and decks | Ciphermaniac');
  const printed = await visitCard('SVP', '124', '?scope=efg');
  assert.match(printed.title, /^Iono \(SVP 124\)/);
  assert.deepEqual([priced.canonical, printed.canonical], [undefined, undefined]);
  assertUnnamed(await visitCard('ZZZ', '999'), 'ZZZ 999');
});

test('a deck names itself, and one the online index lacks claims nothing', async () => {
  const deck = await visitDeck('n%27s_zoroark', '?scope=efg');
  assert.equal(deck.title, "N's Zoroark deck: lists, cards, and matchups | Ciphermaniac");
  assert.equal(deck.canonical, "https://ciphermaniac.com/archetypes/N's_Zoroark");
  assertUnnamed(await visitDeck('Lost_Box'), 'Lost Box');
  assertUnnamed(await visitDeck('%E0%A4%A'), '%E0%A4%A');
});

test('a player page names the player', async () => {
  const known = await visitPlayer('999');
  assert.equal(known.title, 'Zoë $& Player: Pokémon TCG results and decks | Ciphermaniac');
  assert.equal(known.canonical, 'https://ciphermaniac.com/players/999');
  assertUnnamed(await visitPlayer('1'), 'Player');
});

test('the compare page keeps its own file, however its address is spelled', async () => {
  for (const id of ['compare', '%63ompare', 'Compare']) {
    const page = await visitPlayer(id, { file: fileFor('/players/compare') });
    assert.equal(page.title, 'Compare Pokémon TCG players | Ciphermaniac', id);
    assert.equal(page.canonical, 'https://ciphermaniac.com/players/compare', id);
  }
});

test('a live event does not pass for the home page', async () => {
  assertUnnamed(await visit(live as Handler, '/live/toronto', { path: 'toronto' }), 'Live');
});

test('a body that is no use names nothing, and is read again', async () => {
  const cases: Array<[string, unknown, (REPORTS: R2Bucket) => ReturnType<typeof visit>, string]> = [
    [MASTER, [], REPORTS => visitCard('BLK', '083', '', { REPORTS }), 'BLK 083'],
    [DECKS, {}, REPORTS => visitDeck("N's_Zoroark", '', { REPORTS }), "N's Zoroark"],
    [shardOf('999'), [], REPORTS => visitPlayer('999', { REPORTS }), 'Player']
  ];
  for (const [file, bad, open, unnamed] of cases) {
    const files = { ...FILES, [file]: bad };
    const REPORTS = bucket(files);
    assertUnnamed(await open(REPORTS), unnamed);
    files[file] = FILES[file];
    assert.ok((await open(REPORTS)).canonical, `${file} was kept after a bad read`);
  }
});

test('a card or deck shares its own picture, named or not, and the site’s until it has one', async () => {
  const site = 'https://ciphermaniac.com/img/preview.jpg';
  const pictures = 'https://r2.ciphermaniac.com/share-pictures';
  assert.equal((await visitCard('blk', '83')).image, `${pictures}/cards/BLK_083-aaaaaaaaaa.jpg`);
  assert.equal((await visitDeck('Lost_Box')).image, `${pictures}/decks/lost_box-bbbbbbbbbb.jpg`);
  assert.equal((await visitCard('SVP', '124')).image, site, 'no entry');
  const { 'share-pictures/index.json': _, ...before } = FILES;
  assert.equal((await visitCard('BLK', '083', '', { REPORTS: bucket(before) })).image, site, 'no index yet');
});

test('a redrawn picture reaches the page within the hour', async t => {
  t.mock.timers.enable({ apis: ['Date'] });
  const files = { ...FILES };
  const REPORTS = bucket(files);
  const image = async () => (await visitCard('BLK', '083', '', { REPORTS })).image;
  const first = await image();
  files['share-pictures/index.json'] = { 'cards/BLK_083': 'cccccccccc' };
  t.mock.timers.tick(59 * 60 * 1000);
  assert.equal(await image(), first);
  t.mock.timers.tick(60 * 1000);
  assert.match((await image()) ?? '', /BLK_083-cccccccccc\.jpg$/);
});

test('a missing picture index is looked for once a minute, and a failed read keeps the last one', async t => {
  t.mock.timers.enable({ apis: ['Date'] });
  const { 'share-pictures/index.json': index, ...files } = FILES;
  const stored = bucket(files);
  let looked = 0;
  const get = (key: string) => {
    looked += Number(key === 'share-pictures/index.json');
    return stored.get(key);
  };
  const REPORTS = { get } as unknown as R2Bucket;
  const image = async () => (await visitCard('BLK', '083', '', { REPORTS })).image;
  const site = await image();
  assert.deepEqual([await image(), looked], [site, 1]);
  files['share-pictures/index.json'] = index;
  t.mock.timers.tick(60 * 1000);
  const own = await image();
  assert.match(own ?? '', /BLK_083-aaaaaaaaaa\.jpg$/);
  delete files['share-pictures/index.json'];
  t.mock.timers.tick(60 * 60 * 1000);
  assert.deepEqual([await image(), await image(), looked], [own, own, 3]);
  files['share-pictures/index.json'] = '{"cards/BLK_083":"aaaa';
  t.mock.timers.tick(60 * 1000);
  assert.deepEqual([await image(), looked], [own, 4], 'a file cut short is a failed read');
});

test('a slow lookup does not hold up the page', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const REPORTS = { get: () => never() } as unknown as R2Bucket;
  const page = visitDeck("N's_Zoroark", '', { REPORTS });
  t.mock.timers.tick(500);
  assertUnnamed(await page, "N's Zoroark");
});

test('a slow picture costs a page only its picture, and holds up no redirect', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const stored = bucket();
  const REPORTS = {
    get: (key: string) => (key.startsWith('share-pictures/') ? never() : stored.get(key))
  } as unknown as R2Bucket;
  assert.equal((await visitCard('TWM', '130', '', { REPORTS })).status, 301);
  const page = visitCard('BLK', '083', '', { REPORTS });
  await new Promise(resolve => {
    setImmediate(resolve);
  });
  t.mock.timers.tick(500);
  const { title, image } = await page;
  assert.deepEqual(
    [title, image],
    ["N's Plan (BLK 083) play rate and decks | Ciphermaniac", 'https://ciphermaniac.com/img/preview.jpg']
  );
});

test("a named page does not carry the shell file's cache policy, length or ETag", async () => {
  const { status, headers } = await visitDeck("N's_Zoroark");
  assert.equal(status, 200, 'a matching shell ETag must not answer 304');
  assert.equal(headers.get('Cache-Control'), 'public, max-age=0, must-revalidate');
  assert.deepEqual(
    [headers.get('ETag'), headers.get('Content-Length'), headers.get('X-Robots-Tag')],
    [null, null, null]
  );
  const copy = await visitDeck("N's_Zoroark", '', { origin: 'https://ciphermaniac.pages.dev' });
  assert.equal(copy.headers.get('X-Robots-Tag'), 'noindex');
});

test('tags are escaped and replace the previous page’s', () => {
  const hostile: PageMeta = { title: '</title><script>1</script>', description: '"><img src=x>', path: '/a"b' };
  const $ = load(withPageMeta(SHELL, hostile));
  assert.equal($('title').length, 1);
  assert.equal($('title').text(), hostile.title);
  assert.equal($('meta[name=description]').attr('content'), hostile.description);
  assert.equal($('script, img').length, 0);
  assert.equal($('#root').length, 1);
});

test('a list whose scope is its own page declares no address in its HTML', () => {
  for (const path of ['/', '/cards', '/archetypes']) {
    assert.equal(staticPage(path).path, undefined, path);
  }
  assert.equal(staticPage('/trends').path, '/trends');
});
