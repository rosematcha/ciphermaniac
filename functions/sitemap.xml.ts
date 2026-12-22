import { isNonEmptyString, isRecord } from '../shared/data/validate.js';
import { PAGES, SITE_ORIGIN } from '../shared/pageMeta.js';
import { createReleaseResolver } from '../shared/releaseManifest.js';
import { EMBEDDED_RELEASE } from '../shared/generated/release.js';
import { ARCHETYPE_INDEX_KEY } from './lib/api/archetypeIndexKey.js';
import { type Bucket, readText } from './lib/page.js';

interface RequestContext {
  request: Request;
  env: { REPORTS?: Bucket };
}

const ONLINE_MASTER = createReleaseResolver(EMBEDDED_RELEASE).scopePath('online', 'master.json');

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** Each row's address; null for a row without one, or for a file that can't be read. */
async function readPaths(
  bucket: Bucket | undefined,
  file: string,
  addressOf: (row: Record<string, unknown>) => string | null
): Promise<(string | null)[]> {
  try {
    const data: unknown = JSON.parse(await readText(bucket, file));
    const rows = isRecord(data) ? data.items : data;
    if (Array.isArray(rows) && rows.length > 0) {
      return rows.map(row => (isRecord(row) ? addressOf(row) : null));
    }
    console.error('sitemap: no rows in', file);
  } catch (error) {
    console.error('sitemap: data unreadable', error);
  }
  return [null];
}

const deckAddress = ({ name }: Record<string, unknown>) =>
  isNonEmptyString(name) ? `/archetypes/${encodeURIComponent(name)}` : null;

const cardAddress = ({ set, number }: Record<string, unknown>) =>
  isNonEmptyString(set) && isNonEmptyString(number)
    ? `/cards/${encodeURIComponent(set)}/${encodeURIComponent(number)}`
    : null;

/** One address per deck and card the default view can open: those in the online meta. */
async function dataPaths(bucket: Bucket | undefined): Promise<{ paths: string[]; complete: boolean }> {
  const found = await Promise.all([
    readPaths(bucket, ARCHETYPE_INDEX_KEY, deckAddress),
    readPaths(bucket, ONLINE_MASTER, cardAddress)
  ]);
  const paths = found.flat().filter(path => path !== null);
  return { paths, complete: paths.length === found.flat().length };
}

export async function onRequest({ request, env }: RequestContext): Promise<Response> {
  // Serve from Cloudflare Cache API to avoid re-generating on every request.
  // Normalize the cache key to origin + '/sitemap.xml' so query strings
  // (e.g. ?nonce=unique) can't bypass the cache and force a full R2 read +
  // regeneration on every request. The release is in it: a deploy or a rollback changes the list.
  const release = EMBEDDED_RELEASE?.releaseId ?? 'local';
  const cacheKey = new URL(`/sitemap.xml?release=${release}`, request.url).toString();
  const cache = caches.default;
  const cachedResponse = await cache.match(cacheKey);
  if (cachedResponse) {
    return cachedResponse;
  }

  const pages = Object.keys(PAGES).filter(path => !PAGES[path].noindex);
  const data = await dataPaths(env.REPORTS);
  const paths = new Set([...pages, ...data.paths]);

  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...[...paths].map(path => `  <url><loc>${escapeXml(SITE_ORIGIN + path)}</loc></url>`),
    '</urlset>'
  ].join('\n');

  const response = new Response(xml, {
    status: 200,
    headers: {
      'Content-Type': 'application/xml; charset=UTF-8',
      'Cache-Control': data.complete ? 'public, max-age=3600' : 'no-store'
    }
  });

  // Store in Cache API for subsequent requests within the same PoP
  if (data.complete) {
    try {
      await cache.put(cacheKey, response.clone());
    } catch {
      // Cache store failure is non-fatal
    }
  }

  return response;
}
