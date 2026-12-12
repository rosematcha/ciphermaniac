/**
 * Fan-translated images of Japanese-only cards, mirrored from
 * pokemonproxies.com into R2. Never hotlinked: the site is a volunteer
 * project, and its image URLs carry a content hash that changes whenever an
 * image is re-exported.
 *
 * The site has no index file. Its JS bundle carries a Vite glob map from each
 * source path (`../public/images/cards/sets/Delta_Reign/6a-062-Talonflame_ex.png`)
 * to the hashed asset (`/assets/6a-062-Talonflame_ex-BvFdJqJQ.png`). The
 * prefix (`6a`) is the site's own set scheme; .github/scripts/data/jp-proxy-sets.json
 * maps it to the Japanese set code (`M6`), and the number is the Japanese
 * collector number. A prefix with no row there is matched from the City League
 * print map instead (see {@link inferPrefixSets}).
 */
import PROXY_SETS from '../../data/jp-proxy-sets.json';
import { jpCardImageKey, type JpImageTier } from '../../../../shared/data/japanOnlyCards';
import { encodeCardArt } from '../cardArt';
import { PRINT_MAP_KEY, PROXY_MANIFEST_KEY } from './keys';
import type { CityLeagueStore, JpPrintMap } from './types';

export const PROXY_ORIGIN = 'https://www.pokemonproxies.com';

/** Widths of the tiers CardImage requests, as for the English art. */
const TIER_WIDTHS: Record<JpImageTier, number> = { XS: 136, SM: 274, LG: 460 };

export interface ProxyAsset {
  /** Site folder, e.g. `Delta_Reign`. */
  folder: string;
  /** Site set prefix, e.g. `6a`. */
  prefix: string;
  /** Japanese collector number, three digits. */
  number: string;
  /** The site's English name for the card. */
  name: string;
  /** Hashed asset path on the site. */
  asset: string;
}

const BUNDLE_SRC = /<script[^>]+src="(\/assets\/index-[^"]+\.js)"/;
const GLOB_KEY = /\.\.\/public\/images\/cards\/sets\/([^/"`]+)\/(\d+[a-z])-(\d{3})-([^"`/]+?)\.png/g;
const HASHED_ASSET = /\/assets\/(\d+[a-z]-\d{3})-[^"`/]+\.png/g;

/** The bundle path the site's index page loads. */
export function findBundlePath(indexHtml: string): string | null {
  return BUNDLE_SRC.exec(indexHtml)?.[1] ?? null;
}

/**
 * Every card image the bundle knows, joined from its glob keys to its hashed
 * assets by prefix and number. Not by the whole stem: Vite rewrites some
 * characters in asset names (`Tate_&_Liza's` becomes `Tate___Liza's`).
 * @param js - The site's JS bundle
 * @returns One entry per image, in bundle order
 */
export function parseProxyBundle(js: string): ProxyAsset[] {
  const assets = new Map<string, string>();
  for (const match of js.matchAll(HASHED_ASSET)) {
    assets.set(match[1], match[0]);
  }
  const found = new Map<string, ProxyAsset>();
  for (const [, folder, prefix, number, rawName] of js.matchAll(GLOB_KEY)) {
    const id = `${prefix}-${number}`;
    const asset = assets.get(id);
    if (asset) {
      found.set(id, { folder, prefix, number, name: rawName.replaceAll('_', ' '), asset });
    }
  }
  return [...found.values()];
}

const PREFIX_SETS: Record<string, string | null> = PROXY_SETS.prefixes;

/** The Japanese set a site prefix stands for, or null while it is unmapped. */
export function jpSetOfPrefix(prefix: string, prefixes: Record<string, string | null> = PREFIX_SETS): string | null {
  return prefixes[prefix] ?? null;
}

/** Net agreement (matching names less clashing ones) a prefix needs with one set to be mapped to it. */
const MIN_AGREEMENT = 3;

const nameKey = (name: string): string =>
  name
    .normalize('NFD')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
const numberKey = (number: string): string => number.replace(/^0+(?=\d)/, '');

/** Each set's played cards, canonical number to name, so a secret rare speaks for its card. */
function namesBySet(printMap: JpPrintMap): Map<string, Map<string, string>> {
  const sets = new Map<string, Map<string, string>>();
  for (const [key, record] of Object.entries(printMap.prints)) {
    const set = key.split('/')[0].toUpperCase();
    const name = nameKey(record.name ?? '');
    if (name) {
      const names = sets.get(set) ?? new Map<string, string>();
      names.set(numberKey(record.canonicalNumber), name);
      sets.set(set, names);
    }
  }
  return sets;
}

/** Images whose name matches the set's card at that number, less those whose name differs. */
function agreement(assets: ProxyAsset[], names: Map<string, string>): number {
  let score = 0;
  for (const asset of assets) {
    const name = names.get(numberKey(asset.number));
    score += name ? (name === nameKey(asset.name) ? 1 : -1) : 0;
  }
  return score;
}

function bestSet(assets: ProxyAsset[], sets: Map<string, Map<string, string>>): string | null {
  const [best, runnerUp] = [...sets]
    .map(([set, names]) => ({ set, score: agreement(assets, names) }))
    .sort((first, second) => second.score - first.score);
  return best && best.score >= MIN_AGREEMENT && best.score > 2 * Math.max(runnerUp?.score ?? 0, 0) ? best.set : null;
}

/**
 * The prefix map with a set filled in for each prefix it has no row for, read
 * off the City League print map: the set whose played cards carry the site's
 * names at the site's numbers. The two translate some names differently
 * (Fight Arena / Fighting Arena), so a set needs several more agreeing cards
 * than clashing ones and a clear lead over any other. A set a row already
 * names, or that two prefixes both point at, is never inferred, so one set's
 * images are only ever written from one prefix.
 * @param assets - The site's images
 * @param printMap - The City League print map, if one is stored
 * @param prefixes - Rows from jp-proxy-sets.json; a null row keeps its prefix unmapped
 * @returns Prefix to Japanese set
 */
export function inferPrefixSets(
  assets: ProxyAsset[],
  printMap: JpPrintMap | null,
  prefixes: Record<string, string | null> = PREFIX_SETS
): Record<string, string | null> {
  const claimed = new Set(Object.values(prefixes).flatMap(set => (set ? [set.toUpperCase()] : [])));
  const sets = printMap ? namesBySet(printMap) : new Map<string, Map<string, string>>();
  const byPrefix = new Map<string, ProxyAsset[]>();
  for (const asset of assets.filter(asset => !(asset.prefix in prefixes))) {
    byPrefix.set(asset.prefix, byPrefix.get(asset.prefix) ?? []);
    byPrefix.get(asset.prefix)?.push(asset);
  }
  const picks = [...byPrefix].map(([prefix, group]) => ({ prefix, set: bestSet(group, sets) }));
  const inferred: Record<string, string | null> = { ...prefixes };
  for (const { prefix, set } of picks) {
    const alone = picks.filter(pick => pick.set === set).length === 1;
    inferred[prefix] = set && alone && !claimed.has(set) ? set : null;
    if (inferred[prefix]) {
      console.log(`[proxies] prefix ${prefix} matched to ${set} from the print map`);
    }
  }
  return inferred;
}

interface ProxyManifestEntry {
  asset: string;
  name: string;
  mirroredAt: string;
}

/**
 * What has been mirrored, keyed `{SET}/{NNN}`, so a re-exported image (new hash) is mirrored again.
 * Version 2 is the AVIF mirror; a version 1 manifest listed WebP copies, so every image is mirrored
 * again once.
 */
interface ProxyManifest {
  schemaVersion: 2;
  updatedAt: string;
  images: Record<string, ProxyManifestEntry>;
}

export interface ProxyImageStore extends Pick<CityLeagueStore, 'read' | 'write'> {
  putObject(key: string, body: Uint8Array, contentType: string): Promise<void>;
}

export type EncodeTiers = (png: Uint8Array) => Promise<Record<JpImageTier, Uint8Array>>;

/** The PNG as one AVIF per tier, never enlarged, encoded like the English art. */
export const encodeTiers: EncodeTiers = async png => {
  const entries = await Promise.all(
    (Object.keys(TIER_WIDTHS) as JpImageTier[]).map(async tier => {
      const avif = await encodeCardArt(png, TIER_WIDTHS[tier]);
      return [tier, new Uint8Array(avif)] as const;
    })
  );
  return Object.fromEntries(entries) as Record<JpImageTier, Uint8Array>;
};

export interface MirrorProxyImagesOptions {
  store: ProxyImageStore;
  fetchText(url: string): Promise<string>;
  fetchBytes(url: string): Promise<Uint8Array>;
  now: Date;
  /** Test seam for the AVIF encode. */
  encode?: EncodeTiers;
  prefixes?: Record<string, string | null>;
}

async function mirrorOne(entry: ProxyAsset & { set: string }, options: MirrorProxyImagesOptions): Promise<void> {
  const png = await options.fetchBytes(`${PROXY_ORIGIN}${entry.asset}`);
  const tiers = await (options.encode ?? encodeTiers)(png);
  for (const tier of Object.keys(tiers) as JpImageTier[]) {
    await options.store.putObject(jpCardImageKey(entry.set, entry.number, tier), tiers[tier], 'image/avif');
  }
}

async function loadManifest(store: ProxyImageStore): Promise<ProxyManifest> {
  const stored = await store.read<ProxyManifest>(PROXY_MANIFEST_KEY);
  return stored?.schemaVersion === 2 ? stored : { schemaVersion: 2, updatedAt: '', images: {} };
}

/**
 * Mirror every mapped image the site offers that we don't hold yet, or whose
 * asset hash changed since we mirrored it.
 * @param options - Store, fetchers and clock
 * @returns Counts of images mirrored, already current, and skipped for an unmapped prefix
 */
export async function mirrorProxyImages(
  options: MirrorProxyImagesOptions
): Promise<{ mirrored: number; current: number; unmapped: number }> {
  const bundlePath = findBundlePath(await options.fetchText(`${PROXY_ORIGIN}/`));
  if (!bundlePath) {
    throw new Error('pokemonproxies.com: no index bundle on the home page');
  }
  const assets = parseProxyBundle(await options.fetchText(`${PROXY_ORIGIN}${bundlePath}`));
  if (!assets.length) {
    throw new Error('pokemonproxies.com: no card images found in the bundle');
  }
  const printMap = await options.store.read<JpPrintMap>(PRINT_MAP_KEY);
  const prefixes = inferPrefixSets(assets, printMap?.schemaVersion === 1 ? printMap : null, options.prefixes);
  const manifest = await loadManifest(options.store);
  const stats = { mirrored: 0, current: 0, unmapped: 0 };
  const today = options.now.toISOString().slice(0, 10);
  for (const asset of assets) {
    const set = jpSetOfPrefix(asset.prefix, prefixes);
    const key = set ? `${set}/${asset.number}` : '';
    if (!set) {
      stats.unmapped += 1;
    } else if (manifest.images[key]?.asset === asset.asset) {
      stats.current += 1;
    } else {
      await mirrorOne({ ...asset, set }, options);
      manifest.images[key] = { asset: asset.asset, name: asset.name, mirroredAt: today };
      stats.mirrored += 1;
    }
  }
  if (stats.mirrored) {
    manifest.updatedAt = today;
    await options.store.write(PROXY_MANIFEST_KEY, manifest);
  }
  return stats;
}
