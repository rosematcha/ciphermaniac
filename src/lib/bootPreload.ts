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
import { fetchArchetype, fetchArchetypes } from './data/archetypes';
import { fetchPriceMovers, fetchPrices, fetchPricesFor, fetchPrintPrices } from './data/prices';
import { readStored, startsOnline } from './scopeUrl';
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
}

function cardPage(scope: string | null): Fetches {
  const shared = [getSynonymDatabase(), fetchPrices(), fetchPrintPrices()];
  return scope ? [...shared, fetchMaster(scope), fetchArchetypes(scope), fetchCardUsage(scope)] : shared;
}

function archetypePage(slug: string, scope: string | null): Fetches {
  if (!scope) {
    return [getSynonymDatabase()];
  }
  // The page asks the price cut for its own cards; the file is the same whatever it asks for.
  return [
    getSynonymDatabase(),
    fetchArchetype(scope, slug),
    fetchArchetypes(scope),
    fetchOnlineTrendReport(),
    fetchPricesFor(scope, [])
  ];
}

function cards({ rest: [set, number, extra], scope }: Visit): Fetches {
  if (set === undefined) {
    return scope ? [fetchMaster(scope), fetchPricesFor(scope, [])] : [];
  }
  return number && extra === undefined ? cardPage(scope) : [];
}

function archetypes({ rest: [slug, extra], scope }: Visit): Fetches {
  if (slug === undefined) {
    return scope ? [fetchArchetypes(scope)] : [];
  }
  return extra === undefined ? archetypePage(slug, scope) : [];
}

function players({ rest: [id, extra], search }: Visit): Fetches {
  if (id !== undefined) {
    // The router matches the static compare route case-insensitively.
    return id.toLowerCase() !== 'compare' && extra === undefined ? [fetchPlayerProfile(id)] : [];
  }
  const params = new URLSearchParams(search);
  return isDefaultRanking(params.get('q'), params.get('sort'), params.get('dir'), params.get('page'))
    ? [fetchPlayerTop(), fetchPlayerIndexSlim()]
    : [fetchPlayerIndexSlim()];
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

function routeFetches(pathname: string, search: string): Fetches {
  const scope = startsOnline(search, readStored()) ? ONLINE_META_NAME : null;
  const [section = '', ...rest] = pathname.replace(/\/+$/, '').split('/').slice(1).map(decodeURIComponent);
  return Object.hasOwn(SECTIONS, section) ? SECTIONS[section]({ rest, search, scope }) : [];
}

/** The fetches a cold load of `pathname` will make first, started now. */
export function preloadRoute(pathname: string, search: string): void {
  let started: Array<Promise<unknown>> = [];
  try {
    started = routeFetches(pathname, search);
  } catch {
    // A malformed path is the page's to report; it must never stop the app from booting.
  }
  // The page reports its own failures when it reads the same requests.
  for (const promise of started) {
    promise.catch(() => {});
  }
}
