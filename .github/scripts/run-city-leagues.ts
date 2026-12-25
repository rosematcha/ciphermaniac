#!/usr/bin/env node
/**
 * Reads new City League pages into their cache ahead of Daily Data, which then finds them there
 * instead of fetching them, up to fifteen minutes on a busy day, while it holds the R2 lock.
 * Writes only under sources/city-leagues/. When this doesn't run, Daily Data fetches as before.
 */

import { FORMAT_SCOPES } from '../../shared/formats/registry';
import { windowDays } from '../../shared/formats/window';
import { CITY_LEAGUE_FETCH_BUDGET } from './lib/formatMeta';
import { createPoliteFetcher, gatherCityLeagues } from './lib/cityLeagues/index';
import { cityLeagueR2Store } from './lib/cityLeagues/r2Store';

const format = FORMAT_SCOPES.find(({ id }) => id === 'city-leagues');
if (!format) {
  throw new Error('No city-leagues format to read lists for');
}
const now = new Date();
await gatherCityLeagues({
  store: cityLeagueR2Store(),
  fetchText: createPoliteFetcher().fetchText,
  now,
  windowDays: windowDays(format.window, now),
  fetchBudget: CITY_LEAGUE_FETCH_BUDGET
});
