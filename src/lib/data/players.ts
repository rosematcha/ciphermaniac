/**
 * Cross-tournament player profiles.
 *
 * These bodies resolve through the current immutable release. A missing profile
 * is still a normal optional miss because not every searched player has one.
 */

import { createDataClient, dataClient } from './client';
import { decodeSlimIndex } from '../../../shared/playerTypes.js';
import { isNonEmptyString, isRecord } from '../../../shared/data/validate';
import type { PlayerDecks, PlayerIndexEntry, PlayerIndexSlimEntry, PlayerProfile } from '../../types';

import { embeddedRelease } from '../releaseClient';
import { createPlayerBodyReader } from './playerBodyReader';

const { fetchJsonOptional } = dataClient;
const immutableClient = createDataClient({ resolvePath: path => path });

const fetchPlayerBody = createPlayerBodyReader({
  routed: embeddedRelease?.dependencies.playerLayout === 'routes-v1',
  legacy: fetchPlayerJson,
  routes: path => dataClient.fetchJson<Record<string, string>>(path),
  immutable: path => immutableClient.fetchJson(path)
});

// In dev, serve from the local public/ tree (populated by
// `npx tsx scripts/build-players-local.ts`) so we don't need a deploy.
async function fetchPlayerJson<T>(path: string): Promise<T | null> {
  if (import.meta.env?.DEV) {
    const res = await fetch(path);
    // Vite's SPA fallback answers missing files with index.html and a 200, so
    // a genuinely absent player file never 404s in dev. A local miss doesn't
    // mean the player is absent upstream, though — build-players-local seeds
    // are usually partial — so fall through to public R2 before giving up.
    if (res.status === 404 || (res.headers.get('content-type') ?? '').includes('text/html')) {
      return fetchJsonOptional<T>(path);
    }
    if (!res.ok) {
      throw new Error(`Failed to fetch ${path}: ${res.status}`);
    }
    return (await res.json()) as T;
  }
  return fetchJsonOptional<T>(path);
}

/**
 * Slim index (players table + compare autocomplete). `decodeSlimIndex` accepts
 * both wire shapes — the columnar payload the aggregator writes now and the
 * legacy row array — so the frontend keeps working on either side of the
 * aggregator deploy. Falls back to the full index when `index-slim.json` is
 * missing or unrecognizable (full entries are a superset of the slim shape).
 */
export async function fetchPlayerIndexSlim(): Promise<PlayerIndexSlimEntry[] | null> {
  const slim = decodeSlimIndex(await fetchPlayerJson<unknown>('/players/index-slim.json'));
  if (slim) {
    return slim;
  }
  // Through the same decoder, not straight out of the fetch: an `index.json`
  // written before win rate reached the index has no `wins`/`losses`, and the
  // declared type says otherwise. Handed to the table raw, `wins + losses` is
  // NaN and every row's win rate reads as a dash.
  return decodeSlimIndex(await fetchPlayerJson<PlayerIndexEntry[]>('/players/index.json'));
}

type Param = string | null | undefined;

export function isDefaultRanking(query: Param, sort: Param, dir: Param, page: Param): boolean {
  return !query && !sort && !dir && (!page || page === '1');
}

/**
 * The players page's first page under its default ranking, so the table paints before the full
 * index arrives. Null in releases from before the file, and the page then waits for the index.
 */
export async function fetchPlayerTop(): Promise<PlayerIndexSlimEntry[] | null> {
  const rows = decodeSlimIndex(await fetchPlayerJson<unknown>('/players/top.json'));
  // Only a preview: a file the page could not render is dropped, and the page waits for the index.
  // An empty one would paint as "no players match" until the index arrives.
  return rows?.length && rows.every(playerRow) ? rows : null;
}

// The table links each row by its ID, and `encodeURIComponent` throws on a lone surrogate.
const LONE_SURROGATE = /\p{Cs}/u;

const COUNTS = ['eventCount', 'wins', 'losses', 'day2s', 'topCuts', 'tournamentWins'] as const;

function playerRow(row: unknown): boolean {
  return (
    isRecord(row) &&
    isNonEmptyString(row.playerId) &&
    !LONE_SURROGATE.test(row.playerId) &&
    typeof row.name === 'string' &&
    (row.country === undefined || typeof row.country === 'string') &&
    COUNTS.every(field => Number.isFinite(row[field]))
  );
}

export function fetchPlayerProfile(playerId: string): Promise<PlayerProfile | null> {
  return fetchPlayerBody<PlayerProfile>(playerId, 'profile');
}

/**
 * Lazy-fetch decklists for a player. The profile page only requests this when
 * a tournament row is expanded, so most profile views never download it.
 */
export function fetchPlayerDecks(playerId: string): Promise<PlayerDecks | null> {
  return fetchPlayerBody<PlayerDecks>(playerId, 'decks');
}
