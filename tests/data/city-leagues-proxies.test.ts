import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import sharp from 'sharp';

import {
  encodeTiers,
  findBundlePath,
  inferPrefixSets,
  jpSetOfPrefix,
  mirrorProxyImages,
  parseProxyBundle,
  type ProxyImageStore
} from '../../.github/scripts/lib/cityLeagues/proxies';
import PROXY_SETS from '../../.github/scripts/data/jp-proxy-sets.json';
import { PRINT_MAP_KEY, PROXY_MANIFEST_KEY } from '../../.github/scripts/lib/cityLeagues/keys';
import type { JpPrintMap } from '../../.github/scripts/lib/cityLeagues/types';
import { jpCardImageKey } from '../../shared/data/japanOnlyCards';

// pokemonproxies.com saved 2026-10-27: the home page, and the part of its
// bundle that holds the image map.
const fixture = (name: string) => readFileSync(new URL(`../fixtures/city-leagues/${name}`, import.meta.url), 'utf8');

test('the home page names its bundle', () => {
  assert.equal(findBundlePath(fixture('proxies-index.html')), '/assets/index-CXDa139a.js');
  assert.equal(findBundlePath('<html></html>'), null);
});

test('the bundle lists every image with its hashed asset', () => {
  const assets = parseProxyBundle(fixture('proxies-bundle.js.txt'));
  assert.equal(assets.length, 131);
  assert.deepEqual(
    assets.find(asset => asset.prefix === '6a' && asset.number === '062'),
    {
      folder: 'Delta_Reign',
      prefix: '6a',
      number: '062',
      name: 'Talonflame ex',
      asset: '/assets/6a-062-Talonflame_ex-BvFdJqJQ.png'
    }
  );
  // Hashes can contain dashes, and Vite rewrites `&` in asset names.
  assert.equal(assets.find(asset => asset.number === '003')?.asset, '/assets/6a-003-Masquerain-hHhgGS-Z.png');
  assert.equal(
    assets.find(asset => asset.prefix === '6a' && asset.number === '070')?.asset,
    "/assets/6a-070-Tate___Liza's_Training-RGnkiYUX.png"
  );
});

test('every prefix in the bundle is mapped or deliberately left unmapped', () => {
  const prefixes = new Set(parseProxyBundle(fixture('proxies-bundle.js.txt')).map(asset => asset.prefix));
  for (const prefix of prefixes) {
    assert.ok(prefix in PROXY_SETS.prefixes, `prefix ${prefix} has no row in jp-proxy-sets.json`);
  }
  assert.equal(jpSetOfPrefix('6a'), 'M6');
  assert.equal(jpSetOfPrefix('7a'), 'M7');
  assert.equal(jpSetOfPrefix('9z'), null);
});

test('image keys: our own prefix, uppercase set, padded number, one per tier', () => {
  assert.equal(jpCardImageKey('M6', '62', 'SM'), 'jp-card-images/M6/M6_062_SM.avif');
  assert.equal(jpCardImageKey('m6a', '015', 'LG'), 'jp-card-images/M6A/M6A_015_LG.avif');
});

function memoryImageStore(): ProxyImageStore & { objects: Map<string, string>; json: Map<string, unknown> } {
  const objects = new Map<string, string>();
  const json = new Map<string, unknown>();
  return {
    objects,
    json,
    read: async <T>(key: string) => (json.has(key) ? (structuredClone(json.get(key)) as T) : null),
    write: async (key, value) => {
      json.set(key, structuredClone(value));
    },
    putObject: async (key, body, contentType) => {
      objects.set(key, `${contentType}:${body.length}`);
    }
  };
}

function proxySite(bundle: string) {
  const fetched: string[] = [];
  return {
    fetched,
    fetchText: async (url: string) => (url.endsWith('/') ? fixture('proxies-index.html') : bundle),
    fetchBytes: async (url: string) => {
      fetched.push(url);
      return new Uint8Array([1, 2, 3]);
    }
  };
}

const encode = async () => ({ XS: new Uint8Array(1), SM: new Uint8Array(2), LG: new Uint8Array(3) });
const NOW = new Date('2026-10-27T12:00:00Z');

test('mirror: every mapped image once, under its Japanese print', async () => {
  const store = memoryImageStore();
  const site = proxySite(fixture('proxies-bundle.js.txt'));
  const stats = await mirrorProxyImages({ store, ...site, now: NOW, encode });

  assert.deepEqual(stats, { mirrored: 131, current: 0, unmapped: 0 });
  assert.equal(store.objects.size, 131 * 3);
  assert.equal(store.objects.get('jp-card-images/M6/M6_062_SM.avif'), 'image/avif:2');
  assert.ok(store.objects.has('jp-card-images/MEE/MEE_009_LG.avif'), 'Eevee ex from the 6e starter set');
  assert.ok(store.objects.has('jp-card-images/M7/M7_057_SM.avif'), 'Mega Lucario Z ex from 7a');
  assert.ok(site.fetched.includes('https://www.pokemonproxies.com/assets/6a-062-Talonflame_ex-BvFdJqJQ.png'));
});

const WITHOUT_7A = Object.fromEntries(Object.entries(PROXY_SETS.prefixes).filter(([prefix]) => prefix !== '7a'));

/** A print map of names keyed `{set}/{number}`. */
function printMapOf(names: Record<string, string>): JpPrintMap {
  const prints = Object.fromEntries(
    Object.entries(names).map(([key, name]) => [
      key,
      { canonicalNumber: key.split('/')[1], name, en: null, checkedAt: '2026-12-10' }
    ])
  );
  return { schemaVersion: 1, updatedAt: '2026-12-10', prints };
}

/** M7 prints as Limitless names them, Fighting Arena under another translation than the site's. */
const M7_PRINTS = {
  'M7/57': 'Mega Lucario Z ex',
  'M7/30': 'Mega Absol Z ex',
  'M7/44': 'Riolu',
  'M7/75': "Korrina's Determination",
  'M7/78': 'Fighting Arena',
  'M6/62': 'Talonflame ex'
};

test('infer: a prefix without a row takes the set its played cards agree with', () => {
  const assets = parseProxyBundle(fixture('proxies-bundle.js.txt'));
  assert.equal(inferPrefixSets(assets, printMapOf(M7_PRINTS), WITHOUT_7A)['7a'], 'M7');
});

test('infer: a secret rare speaks for its card, and set codes come out uppercase', () => {
  const assets = parseProxyBundle(fixture('proxies-bundle.js.txt'));
  const map = printMapOf({ 'M7a/44': 'Riolu', 'M7a/30': 'Mega Absol Z ex' });
  map.prints['M7a/102'] = { canonicalNumber: '57', name: 'Mega Lucario Z ex', en: null, checkedAt: '2026-12-10' };
  assert.equal(inferPrefixSets(assets, map, WITHOUT_7A)['7a'], 'M7A');
});

test('infer: too few agreeing cards, or clashing names, leave the prefix unmapped', () => {
  const assets = parseProxyBundle(fixture('proxies-bundle.js.txt'));
  const twoCards = printMapOf({ 'M7/57': 'Mega Lucario Z ex', 'M7/44': 'Riolu' });
  assert.equal(inferPrefixSets(assets, twoCards, WITHOUT_7A)['7a'], null);
  assert.equal(inferPrefixSets(assets, null, WITHOUT_7A)['7a'], null);
  const oldSet = printMapOf({
    ...M7_PRINTS,
    'M7/23': 'Charmander',
    'M7/24': 'Charmeleon',
    'M7/25': 'Charizard',
    'M7/31': 'Pidgey',
    'M7/32': 'Pidgeotto',
    'M7/41': 'Pidgeot'
  });
  assert.equal(inferPrefixSets(assets, oldSet, WITHOUT_7A)['7a'], null);
});

test('infer: rows win, a null row stays unmapped, and a set a row names is never taken again', () => {
  const assets = parseProxyBundle(fixture('proxies-bundle.js.txt'));
  const misleading = printMapOf({ 'X1/62': 'Talonflame ex', 'X1/3': 'Masquerain', 'X1/70': "Tate & Liza's Training" });
  assert.equal(inferPrefixSets(assets, misleading)['6a'], 'M6');
  assert.equal(inferPrefixSets(assets, printMapOf(M7_PRINTS), { ...WITHOUT_7A, '7a': null })['7a'], null);
  assert.equal(inferPrefixSets(assets, printMapOf(M7_PRINTS), { ...WITHOUT_7A, '9z': 'M7' })['7a'], null);
});

test('infer: two prefixes that point at one set are both left unmapped', () => {
  const assets = parseProxyBundle(fixture('proxies-bundle.js.txt'));
  const twin = assets.filter(asset => asset.prefix === '7a').map(asset => ({ ...asset, prefix: '7b' }));
  const inferred = inferPrefixSets([...assets, ...twin], printMapOf(M7_PRINTS), WITHOUT_7A);
  assert.equal(inferred['7a'], null);
  assert.equal(inferred['7b'], null);
});

test('mirror: an unmapped prefix is counted, not downloaded, until the print map places it', async () => {
  const site = proxySite(fixture('proxies-bundle.js.txt'));
  const store = memoryImageStore();
  const stats = await mirrorProxyImages({ store, ...site, now: NOW, encode, prefixes: WITHOUT_7A });
  assert.deepEqual(stats, { mirrored: 112, current: 0, unmapped: 19 });
  assert.ok(!site.fetched.some(url => url.includes('/7a-')));

  store.json.set(PRINT_MAP_KEY, printMapOf(M7_PRINTS));
  const placed = await mirrorProxyImages({ store, ...site, now: NOW, encode, prefixes: WITHOUT_7A });
  assert.deepEqual(placed, { mirrored: 19, current: 112, unmapped: 0 });
  assert.ok(store.objects.has('jp-card-images/M7/M7_057_SM.avif'));
});

test('mirror: images a WebP-era manifest lists are mirrored again as AVIF', async () => {
  const store = memoryImageStore();
  await mirrorProxyImages({ store, ...proxySite(fixture('proxies-bundle.js.txt')), now: NOW, encode });
  const manifest = store.json.get(PROXY_MANIFEST_KEY) as { schemaVersion: number };
  store.json.set(PROXY_MANIFEST_KEY, { ...manifest, schemaVersion: 1 });

  const again = proxySite(fixture('proxies-bundle.js.txt'));
  const stats = await mirrorProxyImages({ store, ...again, now: NOW, encode });
  assert.equal(stats.mirrored, 131);
  assert.equal(again.fetched.length, 131);
});

test('mirror: a bundle with no card images fails loudly', async () => {
  const site = proxySite('export const nothing = 1;');
  await assert.rejects(mirrorProxyImages({ store: memoryImageStore(), ...site, now: NOW, encode }), /no card images/);
});

test('mirror: a second run downloads nothing, a re-exported image is mirrored again', async () => {
  const store = memoryImageStore();
  await mirrorProxyImages({ store, ...proxySite(fixture('proxies-bundle.js.txt')), now: NOW, encode });

  const again = proxySite(fixture('proxies-bundle.js.txt'));
  assert.deepEqual(await mirrorProxyImages({ store, ...again, now: NOW, encode }), {
    mirrored: 0,
    current: 131,
    unmapped: 0
  });
  assert.equal(again.fetched.length, 0);

  const reexported = proxySite(
    fixture('proxies-bundle.js.txt').replace('Talonflame_ex-BvFdJqJQ', 'Talonflame_ex-NEWHASH0')
  );
  const stats = await mirrorProxyImages({ store, ...reexported, now: NOW, encode });
  assert.equal(stats.mirrored, 1);
  assert.deepEqual(reexported.fetched, ['https://www.pokemonproxies.com/assets/6a-062-Talonflame_ex-NEWHASH0.png']);
});

test('encode: an AVIF per tier at the widths CardImage asks for', async () => {
  const png = await sharp({ create: { width: 734, height: 1024, channels: 3, background: '#c33' } })
    .png()
    .toBuffer();
  const tiers = await encodeTiers(new Uint8Array(png));
  for (const [tier, width] of [
    ['XS', 136],
    ['SM', 274],
    ['LG', 460]
  ] as const) {
    const meta = await sharp(tiers[tier]).metadata();
    assert.equal(meta.format, 'heif');
    assert.equal(meta.compression, 'av1');
    assert.equal(meta.width, width);
  }
});
