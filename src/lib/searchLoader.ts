/**
 * The global search box's session-cached data sources. Apart from the index and
 * ranking (./globalSearch), so the data starts beside that chunk, not after it.
 * @module lib/searchLoader
 */

import type { PlayerIndexSlimEntry } from '../../shared/playerTypes';
import type { ArchetypeIndexEntry, CardItem } from '../types';
import type { SearchArchive } from './globalSearch';

export interface SearchFetchers {
  cards: (scope: string) => Promise<readonly CardItem[]>;
  archetypes: (scope: string) => Promise<readonly ArchetypeIndexEntry[]>;
  players: () => Promise<readonly PlayerIndexSlimEntry[] | null>;
  tournaments: () => Promise<readonly string[]>;
  archive: () => Promise<SearchArchive | null>;
}

function memoize<T>(fetch: (key: string) => Promise<T>): (key: string) => Promise<T> {
  const cache = new Map<string, Promise<T>>();
  return key => {
    let pending = cache.get(key);
    if (!pending) {
      pending = fetch(key);
      cache.set(key, pending);
      // A failure is evicted so the next open retries instead of caching it.
      pending.catch(() => cache.delete(key));
    }
    return pending;
  };
}

/**
 * Session-cached source loaders. Nothing is fetched until a method is called,
 * which the box does only once it is opened; the players index is the
 * heaviest and must never load with the page. Cards and archetypes cache per
 * scope; players, tournaments, and the archive once.
 * @param fetchers - The underlying data fetchers
 * @returns Memoized loaders with the same shape
 */
export function createSearchLoader(fetchers: SearchFetchers): SearchFetchers {
  const players = memoize(() => fetchers.players());
  const tournaments = memoize(() => fetchers.tournaments());
  const archive = memoize(() => fetchers.archive());
  return {
    cards: memoize(scope => fetchers.cards(scope)),
    archetypes: memoize(scope => fetchers.archetypes(scope)),
    players: () => players(''),
    tournaments: () => tournaments(''),
    archive: () => archive('')
  };
}
