#!/usr/bin/env node
/**
 * Draws the pictures card and deck links show (shared/sharePictures.ts), for the live release.
 *
 * Runs after each Card Assets run (share-pictures.yml). It draws only what is not stored yet, from
 * the card art the image mirror already keeps in R2, and writes the index last, so a page is never
 * sent to a picture that isn't there. A replaced picture stays, since posts keep the address they
 * were made with. The first run draws every page's; until it has, pages show the site's.
 *
 * Usage:
 *   npx tsx .github/scripts/run-share-pictures.ts              # draw + upload
 *   npx tsx .github/scripts/run-share-pictures.ts --out <dir>  # public data in, local files out
 */
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { r2Config } from './lib/env';
import { createR2Client, isNotFound, putJsonIfChanged, runR2Batch, withR2Retry } from './lib/r2.mjs';
import { listR2Objects } from './lib/r2Inventory.mjs';
import { loadEventSources, productionScopeKey } from './lib/build/productionRelease';
import { releaseFormatRoots } from './lib/build/formatReports';
import {
  assertInter,
  cardPictures,
  type DeckEntry,
  deckPictures,
  drawPicture,
  type OnlineMeta,
  type PagePictures,
  type Picture,
  pictureVersion,
  windowDays
} from './lib/sharePictures';
import { tierSource } from '../../scripts/cardImageSource';
import { isMissingObject } from '../../scripts/cdnObject';
import { cardImageKey } from '../../src/components/cardImage/sources';
import { pictureKey, SHARE_INDEX_KEY, SHARE_PREFIX } from '../../shared/sharePictures';

export interface Store {
  /** An object's bytes, or null when there is none; any other failure throws. */
  get(key: string): Promise<Buffer | null>;
  /** The same for a public address. */
  fetch(url: string): Promise<Buffer | null>;
  /** The keys of stored pictures. */
  list(): Promise<Set<string>>;
  putPicture(key: string, body: Buffer): Promise<void>;
  putIndex(index: Record<string, string>): Promise<void>;
}

type Index = Record<string, string>;

async function readJson<T>(store: Pick<Store, 'get'>, key: string): Promise<T | null> {
  const body = await store.get(key);
  return body && (JSON.parse(body.toString('utf8')) as T);
}

/** Every card and deck page, and the pictures it would share, from the live release. */
async function discoverPages(store: Pick<Store, 'get'>): Promise<PagePictures[]> {
  const read = <T>(key: string) => readJson<T>(store, key);
  const need = async <T>(key: string): Promise<T> => {
    const value = await read<T>(key.replace(/^\/+/, ''));
    if (value === null) {
      throw new Error(`Share pictures need ${key}`);
    }
    return value;
  };
  const { release, sources } = await loadEventSources({ read });
  const [facets, { routes }, { items }, meta] = await Promise.all([
    need<Record<string, unknown>>(productionScopeKey(release, 'assets', 'data/card-facets.json')),
    need<{ routes: Record<string, string> }>(productionScopeKey(release, 'assets', 'card-routes.json')),
    need<Pick<OnlineMeta, 'items'>>(productionScopeKey(release, 'online', 'master.json')),
    need<{ windowStart: string; windowEnd: string }>(productionScopeKey(release, 'online', 'meta.json'))
  ]);
  const window = windowDays(meta);
  const roots = [
    productionScopeKey(release, 'online', ''),
    // Newest first: a deck's art is the latest major's.
    ...Object.keys(sources)
      .sort()
      .reverse()
      .map(event => sources[event]),
    // Last, since an old format can hold another deck of the same name: Sylveon, Tera Box.
    ...(await releaseFormatRoots({ read }, release))
  ];
  const decks: DeckEntry[][] = [];
  await runR2Batch([...roots.entries()], async ([i, root]) => {
    const index = await need<DeckEntry[] | { archetypes: DeckEntry[] }>(
      `${root.replace(/\/+$/, '')}/archetypes/index.json`
    );
    decks[i] = Array.isArray(index) ? index : index.archetypes;
  });
  return [
    ...cardPictures(Object.keys(facets), new Set(Object.keys(routes)), { items, window }),
    ...deckPictures(decks[0], decks.slice(1).flat(), window)
  ];
}

/** A card's art from our mirror, or from where the mirror gets it: the mirror drops cards no report holds. */
async function cardArt(store: Store, card: string): Promise<Buffer | null> {
  const [set, number] = card.split('/');
  const mirrored = await store.get(cardImageKey(set, number, 'LG'));
  if (mirrored) {
    return mirrored;
  }
  for (const url of tierSource(set, number, 'LG').urls) {
    const source = await store.fetch(url);
    if (source) {
      return source;
    }
  }
  return null;
}

/** Stores a picture unless it already is. False when none of its cards has art. */
async function ensurePicture(store: Store, key: string, { art, share }: Picture): Promise<boolean> {
  const cards = (await Promise.all(art.map(card => cardArt(store, card)))).filter(card => card !== null);
  if (cards.length === 0) {
    return false;
  }
  await store.putPicture(key, await drawPicture(cards, share));
  return true;
}

/**
 * Draws what is missing. A page whose number can't be drawn gets its plain art, then the picture it
 * has in `last`, or no entry at all.
 */
async function drawPages(store: Store, pages: PagePictures[], stored: ReadonlySet<string>, last: Index) {
  const index: Index = {};
  const stats = { drawn: 0, noArt: 0, failed: 0 };
  await runR2Batch(pages, async ({ id, pictures }) => {
    for (const picture of pictures) {
      const version = pictureVersion(picture);
      const key = pictureKey(id, version);
      try {
        const kept = stored.has(key);
        if (kept || (await ensurePicture(store, key, picture))) {
          index[id] = version;
          stats.drawn += kept ? 0 : 1;
          return;
        }
      } catch (error) {
        stats.failed++;
        console.error(`  ${key}: ${error instanceof Error ? error.message : String(error)}`);
        if (stored.has(pictureKey(id, last[id]))) {
          index[id] = last[id];
        }
      }
    }
    stats.noArt++;
  });
  return { index, stats };
}

export async function runSharePictures(store: Store) {
  await assertInter();
  const [pages, stored, last] = await Promise.all([
    discoverPages(store),
    store.list(),
    readJson<Index>(store, SHARE_INDEX_KEY).catch((error: unknown) => {
      // A damaged index is replaced, not a reason to stop.
      if (error instanceof SyntaxError) {
        return null;
      }
      throw error;
    })
  ]);
  const { index, stats } = await drawPages(store, pages, stored, last ?? {});
  await store.putIndex(Object.fromEntries(Object.entries(index).sort(([a], [b]) => (a < b ? -1 : 1))));
  console.log('[share-pictures]', { pages: pages.length, stored: stored.size, ...stats });
  if (stats.failed > 0) {
    throw new Error(`${stats.failed} share picture(s) could not be drawn`);
  }
  return index;
}

async function fetchPublic(url: string): Promise<Buffer | null> {
  return withR2Retry(async () => {
    const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    if (await isMissingObject(response)) {
      return null;
    }
    if (!response.ok) {
      throw Object.assign(new Error(`HTTP ${response.status} for ${url}`), {
        $metadata: { httpStatusCode: response.status }
      });
    }
    return Buffer.from(await response.arrayBuffer());
  });
}

function r2Store(): Store {
  const { bucket, ...credentials } = r2Config();
  const client = createR2Client(credentials);
  return {
    async get(key) {
      try {
        return await withR2Retry(async () => {
          const { Body } = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
          return Buffer.from(await Body!.transformToByteArray());
        });
      } catch (error) {
        if (isNotFound(error)) {
          return null;
        }
        throw error;
      }
    },
    fetch: fetchPublic,
    async list() {
      const stored = new Set<string>();
      for await (const { Key } of listR2Objects(client, bucket, SHARE_PREFIX)) {
        if (Key) {
          stored.add(Key);
        }
      }
      return stored;
    },
    async putPicture(key, body) {
      await withR2Retry(() =>
        client.send(
          new PutObjectCommand({
            Bucket: bucket,
            Key: key,
            Body: body,
            ContentType: 'image/jpeg',
            CacheControl: 'public, max-age=31536000, immutable'
          })
        )
      );
    },
    async putIndex(index) {
      await putJsonIfChanged(client, bucket, SHARE_INDEX_KEY, { value: index, cacheControl: 'public, max-age=300' });
    }
  };
}

/** The public bucket to read, a folder to write. */
function localStore(dir: string): Store {
  const write = async (key: string, body: Buffer | string) => {
    await mkdir(dirname(join(dir, key)), { recursive: true });
    await writeFile(join(dir, key), body);
  };
  return {
    async get(key) {
      if (key.startsWith(SHARE_PREFIX)) {
        return readFile(join(dir, key)).catch(() => null);
      }
      return fetchPublic(`https://r2.ciphermaniac.com/${encodeURI(key)}`);
    },
    fetch: fetchPublic,
    async list() {
      const files = await readdir(join(dir, SHARE_PREFIX), { recursive: true }).catch(() => []);
      return new Set(files.map(file => `${SHARE_PREFIX}${file}`));
    },
    putPicture: write,
    putIndex: index => write(SHARE_INDEX_KEY, JSON.stringify(index))
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const out = process.argv.indexOf('--out');
  runSharePictures(out < 0 ? r2Store() : localStore(process.argv[out + 1])).catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
