/**
 * Serves the app shell with one card's, archetype's or player's own title and preview tags
 * (shared/pageMeta.ts), named from the deployed release's data.
 * @module functions/lib/page
 */

import { coalescedRead } from '../../shared/coalesce.js';
import { type PageMeta, withPageMeta } from '../../shared/pageMeta.js';

export interface Bucket {
  get(key: string): Promise<{ text(): Promise<string> } | null>;
}

export interface PageContext<Param extends string> {
  request: Request;
  env: { REPORTS?: Bucket };
  params: Record<Param, string>;
  /** The static file for an address: this request's, or the one given. */
  next: (url?: string) => Promise<Response>;
  waitUntil: (work: Promise<unknown>) => void;
}

/** A file's text. Throws when there is none. */
export async function readText(bucket: Bucket | undefined, path: string): Promise<string> {
  const object = await bucket?.get(path.replace(/^\/+/, ''));
  if (!object) {
    throw new Error(`Missing data file: ${path}`);
  }
  return object.text();
}

// A release's files never change under their paths, so an isolate keeps the shared few it reads.
const kept = new WeakMap<Bucket, Map<string, unknown>>();
const joinRead = coalescedRead<unknown>(5000);

/** What `parse` makes of a file, kept for the isolate's life. `parse` throws on a body that is no use, so none is kept. */
export async function readShared<T>(bucket: Bucket | undefined, path: string, parse: (text: string) => T): Promise<T> {
  if (!bucket) {
    throw new Error('No data bucket');
  }
  const files = kept.get(bucket) ?? new Map<string, unknown>();
  kept.set(bucket, files);
  if (!files.has(path)) {
    files.set(path, await joinRead(bucket, path, async () => parse(await readText(bucket, path))));
  }
  return files.get(path) as T;
}

/** A route param as written in the app's data; Pages hands it over still percent-encoded. */
export function decodeParam(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

const LOOKUP_MS = 500;

/** What a lookup found, or null when it failed or took too long for a page to wait on it. */
function inTime<T>(lookup: Promise<T | null>): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<null>(resolve => {
    timer = setTimeout(resolve, LOOKUP_MS, null);
  });
  const settled = lookup.catch((error: unknown) => {
    console.error('page tags: lookup failed', error);
    return null;
  });
  return Promise.race([settled, limit]).finally(() => clearTimeout(timer));
}

/**
 * The shell with the tags `lookup` finds, or else `unnamed`'s; a lookup may answer with a redirect
 * instead. Everything a page asks storage goes in the one lookup, so one limit covers it all. A
 * lookup that finds nothing can't tell a made-up address from a real page its files leave out, so
 * either way the page is a 200 that search engines may keep.
 */
export async function servePage(
  { request, next, waitUntil }: Pick<PageContext<never>, 'request' | 'next' | 'waitUntil'>,
  unnamed: PageMeta,
  lookup: Promise<PageMeta | Response | null>
): Promise<Response> {
  // A slow lookup still finishes, and warms the isolate for the next visit.
  waitUntil(lookup.catch(() => null));
  // The bare address drops the visitor's ETag: the shell's never changes with the tags, so a match
  // would answer 304 and keep old ones.
  const [shell, found] = await Promise.all([next(request.url), inTime(lookup)]);
  if (found instanceof Response) {
    return found;
  }
  if (shell.status !== 200) {
    return shell;
  }
  const headers = new Headers(shell.headers);
  for (const name of ['Content-Length', 'ETag', 'Last-Modified']) {
    headers.delete(name);
  }
  headers.set('Cache-Control', 'public, max-age=0, must-revalidate');
  if (new URL(request.url).hostname === 'ciphermaniac.pages.dev') {
    headers.set('X-Robots-Tag', 'noindex');
  }
  return new Response(withPageMeta(await shell.text(), found ?? unnamed), { headers });
}
