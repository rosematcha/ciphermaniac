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
import { fetchPrices, fetchPricesFor, fetchPrintPrices } from './data/prices';
import { readStored, startsOnline } from './scopeUrl';
import { fetchPlayerIndexSlim, fetchPlayerTop, isDefaultRanking } from './data/players';
import { fetchMaster } from './data/reports';
import { fetchOnlineTrendReport } from './data/trends';
import { getSynonymDatabase } from '../utils/cardSynonyms';

function cardPage(scope: string | null): Array<Promise<unknown>> {
  const shared = [getSynonymDatabase(), fetchPrices(), fetchPrintPrices()];
  return scope ? [...shared, fetchMaster(scope), fetchArchetypes(scope), fetchCardUsage(scope)] : shared;
}

function archetypePage(slug: string, scope: string | null): Array<Promise<unknown>> {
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

function routeFetches(pathname: string, search: string): Array<Promise<unknown>> {
  const scope = startsOnline(search, readStored()) ? ONLINE_META_NAME : null;
  const [, section, first, second, extra] = pathname.split('/').map(decodeURIComponent);
  if (section === 'cards' && first && second && extra === undefined) {
    return cardPage(scope);
  }
  if (section === 'players' && first === undefined) {
    const params = new URLSearchParams(search);
    return isDefaultRanking(params.get('q'), params.get('sort'), params.get('dir'), params.get('page'))
      ? [fetchPlayerTop(), fetchPlayerIndexSlim()]
      : [fetchPlayerIndexSlim()];
  }
  return section === 'archetypes' && first && second === undefined ? archetypePage(first, scope) : [];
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
