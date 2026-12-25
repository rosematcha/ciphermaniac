/** Which picture a card or deck link shows, when its address changes, and what a run draws. */

import assert from 'node:assert/strict';
import test from 'node:test';
import sharp from 'sharp';
import { runSharePictures, type Store } from '../../.github/scripts/run-share-pictures';
import {
  assertInter,
  cardPictures,
  deckPictures,
  drawPicture,
  pictureVersion,
  windowDays
} from '../../.github/scripts/lib/sharePictures';
import { pictureUrl, SHARE_INDEX_KEY } from '../../shared/sharePictures';

const WINDOW = { days: '8–21 December', month: '2026-12' };
const art = (id: string) => id.replace('_', '/');
const mirrored = (id: string) => `card-images/${id.split('_')[0]}/${id}_R_EN_LG.avif`;

test('only a card in enough online decks gets the number, with its plain art behind it', () => {
  const items = [
    { set: 'MEG', number: '114', pct: 91.07 },
    { set: 'POR', number: 62, pct: 4.99 }
  ];
  // The route table spells a number without its leading zeros.
  const redirects = new Set(['PAL::172', 'ASC::16']);
  const cards = ['MEG::114', 'POR::062', 'LOR::131', 'PAL::172', 'ASC::016'];
  const pages = cardPictures(cards, redirects, { window: WINDOW, items });
  assert.deepEqual(pages, [
    {
      id: 'cards/MEG_114',
      pictures: [{ art: [art('MEG_114')], share: { percent: '91%', ...WINDOW } }, { art: [art('MEG_114')] }]
    },
    { id: 'cards/POR_062', pictures: [{ art: [art('POR_062')] }] },
    { id: 'cards/LOR_131', pictures: [{ art: [art('LOR_131')] }] }
  ]);
});

test('a deck shows its number only for online play, and both cards when it is named for two', () => {
  const online = [{ name: 'Alakazam_Dudunsparce', percent: 0.0346, thumbnails: ['MEG/056', 'TEF/129'] }];
  const others = [
    { name: 'alakazam_dudunsparce', percent: 0.5, thumbnails: ['MEG/056'] },
    { name: 'Gardevoir', percent: 0.156, thumbnails: ['SVI/86'] },
    { name: 'Other', percent: 0.3 }
  ];
  const both = [art('MEG_056'), art('TEF_129')];
  assert.deepEqual(deckPictures(online, others, WINDOW), [
    {
      id: 'decks/alakazam_dudunsparce',
      pictures: [{ art: both, share: { percent: '3%', ...WINDOW } }, { art: both }]
    },
    { id: 'decks/gardevoir', pictures: [{ art: [art('SVI_086')] }] }
  ]);
});

test('the days shown are the first and last the report covers', () => {
  const days = (windowStart: string, windowEnd: string) => windowDays({ windowStart, windowEnd }).days;
  assert.equal(days('2026-12-08T00:00:00.000Z', '2026-12-22T00:00:00.000Z'), WINDOW.days);
  assert.equal(days('2026-11-25T00:00:00.000Z', '2026-12-09T00:00:00.000Z'), '25 November – 8 December');
});

test('a number that holds is drawn once a month, not each day its dates move', () => {
  const version = (percent: string, windowEnd: string) =>
    pictureVersion({ art: ['MEG/114'], share: { percent, ...windowDays({ windowStart: windowEnd, windowEnd }) } });
  const first = version('6%', '2026-12-10T00:00:00Z');
  assert.equal(version('6%', '2026-12-24T00:00:00Z'), first);
  assert.notEqual(version('7%', '2026-12-24T00:00:00Z'), first);
  assert.notEqual(version('6%', '2027-01-10T00:00:00Z'), first);
  assert.notEqual(version('6%', '2027-12-10T00:00:00Z'), first, 'a year on is a new picture');
});

test('text is set in Inter, and a font that was not used is an error', async () => {
  await assertInter();
  await assert.rejects(assertInter('Not Inter'), /was not used/);
});

const CARD = await sharp({ create: { width: 460, height: 640, channels: 3, background: '#a33' } })
  .avif()
  .toBuffer();

test('every picture is a 1200x630 JPEG', async () => {
  for (const cards of [[CARD], [CARD, CARD]]) {
    for (const share of [undefined, { percent: '100%', days: '25 November – 8 December', month: '2026-12' }]) {
      const { format, width, height } = await sharp(await drawPicture(cards, share)).metadata();
      assert.deepEqual([format, width, height], ['jpeg', 1200, 630]);
    }
  }
});

/** A bucket holding one release: a popular card, a retro one, one the mirror dropped, one with no art, and a deck. */
function memoryStore() {
  const files = new Map<string, unknown>();
  const roots = Object.fromEntries(
    ['catalogs', 'online', 'trends', 'players', 'prices', 'snapshots', 'assets'].map(scope => [
      scope,
      `/releases/v1/${scope}/abcdefabcdef`
    ])
  );
  files.set('current.json', { releaseId: 'one' });
  files.set('build/v1/releases/one.json', {
    contractVersion: 2,
    releaseId: 'one',
    publishedAt: '2026-12-22T00:00:00Z',
    roots,
    events: {},
    dependencies: {}
  });
  const online = 'releases/v1/online/abcdefabcdef';
  const assets = 'releases/v1/assets/abcdefabcdef';
  files.set(`${assets}/data/card-facets.json`, { 'MEG::114': {}, 'LOR::131': {}, 'UP::101': {}, 'TEF::006': {} });
  files.set(`${assets}/card-routes.json`, { routes: {} });
  files.set(`${online}/meta.json`, { windowStart: '2026-12-08T00:00:00Z', windowEnd: '2026-12-22T00:00:00Z' });
  files.set(`${online}/archetypes/index.json`, [{ name: 'Dragapult', percent: 0.07, thumbnails: ['MEG/114'] }]);
  const setShare = (pct: number) => files.set(`${online}/master.json`, { items: [{ set: 'MEG', number: '114', pct }] });
  setShare(91);
  const images = new Set([mirrored('MEG_114'), mirrored('LOR_131')]);
  const pictures = new Set<string>();
  const store: Store = {
    get: async key => (images.has(key) ? CARD : files.has(key) ? Buffer.from(JSON.stringify(files.get(key))) : null),
    fetch: async url => (url.includes('/TEF_006_') ? CARD : null),
    list: async () => new Set(pictures),
    putPicture: async key => void pictures.add(key),
    putIndex: async index => void files.set(SHARE_INDEX_KEY, index)
  };
  return { store, files, setShare, images, pictures, run: () => runSharePictures(store) };
}

test('a run draws what is missing, gives a changed number a new address, and keeps the old picture', async () => {
  const { setShare, pictures, run } = memoryStore();
  const first = await run();
  assert.deepEqual(Object.keys(first).sort(), ['cards/LOR_131', 'cards/MEG_114', 'cards/TEF_006', 'decks/dragapult']);
  assert.equal(pictures.size, 4);
  assert.deepEqual(await run(), first);
  assert.equal(pictures.size, 4, 'nothing is drawn twice');

  setShare(92);
  const second = await run();
  assert.notEqual(second['cards/MEG_114'], first['cards/MEG_114']);
  assert.equal(second['cards/LOR_131'], first['cards/LOR_131']);
  assert.ok(pictures.has(`share-pictures/cards/MEG_114-${first['cards/MEG_114']}.jpg`));
});

test("a deck an old format shares a name with keeps its major's art", async () => {
  const { files, images, run } = memoryStore();
  const root = (folder: string) => `releases/v1/${folder}/abcdefabcdef`;
  const event = '2026-09-26, Regional Championship Brisbane';
  const manifest = files.get('build/v1/releases/one.json') as { roots: Record<string, string>; events: object };
  manifest.roots.formats = `/${root('formats')}`;
  manifest.events = { [event]: `/${root(`events/${event}`)}` };
  files.set(`${root('formats')}/index.json`, { formats: [{ id: 'sum-lot' }] });
  const decks = (card: string) => [{ name: 'Sylveon', percent: 0.1, thumbnails: [card] }];
  files.set(`${root('formats')}/sum-lot/archetypes/index.json`, decks('GRI/092'));
  files.set(`${root(`events/${event}`)}/archetypes/index.json`, decks('PRE/040'));
  images.add(mirrored('PRE_040')).add(mirrored('GRI_092'));
  assert.equal((await run())['decks/sylveon'], pictureVersion({ art: [art('PRE_040')] }));
});

test('a number that cannot be stored falls back to the plain art, and the run reports it', async () => {
  const { store, images, run } = memoryStore();
  const put = store.putPicture;
  const index: Record<string, string> = {};
  store.putIndex = async written => void Object.assign(index, written);
  let failures = 0;
  store.putPicture = async (key, body) => {
    if (key.includes('MEG_114') && failures++ === 0) {
      throw new Error('R2 is down');
    }
    await put(key, body);
  };
  await assert.rejects(run(), /1 share picture/);
  assert.equal(index['cards/MEG_114'], pictureVersion({ art: [art('MEG_114')] }));
  images.clear();
  await run();
  assert.ok(index['cards/LOR_131'], 'a stored picture needs no art to stay');
});

test('a stored index that is damaged is replaced', async () => {
  const { store, run } = memoryStore();
  const first = await run();
  const { get } = store;
  store.get = async key => (key === SHARE_INDEX_KEY ? Buffer.from('{"cards/MEG') : get(key));
  assert.deepEqual(await run(), first);
});

test("a page's picture is found in the index, and one cut short is not", () => {
  const index = '{"cards/MEG_114":"abc","decks/dragapult":"de';
  assert.match(pictureUrl(index, 'cards/MEG_114') ?? '', /MEG_114-abc\.jpg$/);
  assert.equal(pictureUrl(index, 'decks/dragapult'), null);
  assert.equal(pictureUrl(index, 'decks/raichu'), null);
});

test('a page none of whose pictures can be stored keeps the one it has', async () => {
  const { store, files, setShare, run } = memoryStore();
  const first = await run();
  setShare(92);
  const put = store.putPicture;
  store.putPicture = async () => {
    throw new Error('R2 is down');
  };
  await assert.rejects(run(), /could not be drawn/);
  assert.deepEqual(files.get(SHARE_INDEX_KEY), first);
  store.putPicture = put;
  assert.notEqual((await run())['cards/MEG_114'], first['cards/MEG_114']);
});
