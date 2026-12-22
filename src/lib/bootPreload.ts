/**
 * Start a cold load's route data at boot. Pages create their fetches only once their lazy chunk
 * has downloaded and the scope list has loaded, so on a phone the data used to start 1.6-2.1 s
 * after navigation. These are the same readers with the same arguments the page calls, and the
 * data client shares one request per URL, so the page picks up the requests already in flight.
 * A wrong guess costs one download, never a wrong render.
 * @module src/lib/bootPreload
 */

import { ONLINE_META_NAME } from './constants';
import { fetchCardUsage } from './data/cards';
import { dataClient } from './data/client';
import { tournamentPath } from './data/paths';
import { fetchArchetype, fetchArchetypes } from './data/archetypes';
import { fetchPriceMovers, fetchPrices, fetchPricesFor, fetchPrintPrices } from './data/prices';
import { adoptedScope, readStored, startsOnline } from './scopeUrl';
import { fetchPlayerIndexSlim, fetchPlayerProfile, fetchPlayerTop, isDefaultRanking } from './data/players';
import { fetchMaster } from './data/reports';
import { fetchMajorsTrendReport, fetchOnlineTrendReport } from './data/trends';
import { getSynonymDatabase } from '../utils/cardSynonyms';

type Fetches = Array<Promise<unknown>>;

interface Visit {
  /** Path segments after the section, decoded. */
  rest: string[];
  search: string;
  /** The scope the page will open on, or null while it can't be known before the catalog loads. */
  scope: string | null;
  /** A hover, not a navigation: skip any report the scope may lack. */
  hover: boolean;
  /** A cold load, where the page's chunk is slow enough that even heavy files pay off. */
  boot: boolean;
}

function cardPage(scope: string | null): Fetches {
  const shared = [getSynonymDatabase(), fetchPrices(), fetchPrintPrices()];
  return scope ? [...shared, fetchMaster(scope), fetchArchetypes(scope), fetchCardUsage(scope)] : shared;
}

function archetypePage(slug: string, { scope, hover, search }: Visit): Fetches {
  // A hovered link (an old deck in a player's history) can name an archetype this scope doesn't
  // have; only a followed link is worth the miss.
  if (!scope || hover) {
    return [getSynonymDatabase()];
  }
  // Matchups asks for its table and the code that reads it first, ahead of the far larger card
  // names. The figures above the table wait for the page to draw.
  const table: Fetches =
    scope === ONLINE_META_NAME && new URLSearchParams(search).get('tab') === 'matchups'
      ? [
          dataClient.fetchJsonOptional(`${tournamentPath(scope)}/archetypes/${encodeURIComponent(slug)}/matchups.json`),
          import('../pages/archetypePage/loadLists')
        ]
      : [];
  const fetches = [...table, fetchArchetypes(scope), fetchArchetype(scope, slug), getSynonymDatabase()];
  if (table.length > 0) {
    return fetches;
  }
  // The page asks the price cut for its own cards; the file is the same whatever it asks for.
  fetches.push(fetchPricesFor(scope, []));
  // Only the online meta shows the trend chart.
  return scope === ONLINE_META_NAME ? [...fetches, fetchOnlineTrendReport()] : fetches;
}

function cards({ rest: [set, number, extra], scope }: Visit): Fetches {
  if (set === undefined) {
    return scope ? [fetchMaster(scope), fetchPricesFor(scope, [])] : [];
  }
  return number && extra === undefined ? cardPage(scope) : [];
}

function archetypes(visit: Visit): Fetches {
  const [slug, extra] = visit.rest;
  if (slug === undefined) {
    return visit.scope ? [fetchArchetypes(visit.scope)] : [];
  }
  return extra === undefined ? archetypePage(slug, visit) : [];
}

function players({ rest: [id, extra], search, boot }: Visit): Fetches {
  if (id !== undefined) {
    // The router matches the static compare route case-insensitively.
    return id.toLowerCase() !== 'compare' && extra === undefined ? [fetchPlayerProfile(id)] : [];
  }
  const params = new URLSearchParams(search);
  if (!isDefaultRanking(params.get('q'), params.get('sort'), params.get('dir'), params.get('page'))) {
    return [fetchPlayerIndexSlim()];
  }
  // The full index is a megabyte. Started on a hover or click, its parse lands as the page draws and
  // holds it up; the page's own request, made as it draws, lands after the first paint.
  return boot ? [fetchPlayerTop(), fetchPlayerIndexSlim()] : [fetchPlayerTop()];
}

function startsMajors(): boolean {
  try {
    return localStorage.getItem('cm:trendsSource') === 'majors';
  } catch {
    return false;
  }
}

/** The trends page shows one source, the one remembered by its toggle, above the price movers. */
function trends({ rest }: Visit): Fetches {
  if (rest.length > 0) {
    return [];
  }
  return [startsMajors() ? fetchMajorsTrendReport() : fetchOnlineTrendReport(), fetchPriceMovers()];
}

const SECTIONS: Record<string, (visit: Visit) => Fetches> = {
  cards,
  archetypes,
  players,
  trends
};

/** The scope the target will open on, or null while only the catalog can say. */
function targetScope(search: string, inApp: boolean): string | null {
  if (inApp) {
    // A link without its own scope keeps the app's; one naming a scope needs the catalog.
    return startsOnline(search, null) ? adoptedScope() : null;
  }
  return startsOnline(search, readStored()) ? ONLINE_META_NAME : null;
}

function routeFetches(pathname: string, search: string, intent: string): Fetches {
  const scope = targetScope(search, intent !== 'initial');
  const [section = '', ...rest] = pathname.replace(/\/+$/, '').split('/').slice(1).map(decodeURIComponent);
  return Object.hasOwn(SECTIONS, section)
    ? SECTIONS[section]({ rest, search, scope, hover: intent === 'preload', boot: intent === 'initial' })
    : [];
}

/**
 * The fetches a load of `pathname` will make first, started now: at boot (`initial`), or when a
 * link is hovered (`preload`) or followed, with the router's intent.
 */
export function preloadRoute(pathname: string, search: string, intent = 'initial'): void {
  let started: Array<Promise<unknown>> = [];
  try {
    started = routeFetches(pathname, search, intent);
  } catch {
    // A malformed path is the page's to report; it must never stop the app from booting.
  }
  // The page reports its own failures when it reads the same requests.
  for (const promise of started) {
    promise.catch(() => {});
  }
}
