import { formatScopeKey } from '../../shared/formats/registry';
import { nameFromTournamentKey } from './format';

const CITY_LEAGUES = formatScopeKey('city-leagues');

/** A report's name in a sentence, where nothing around it says City Leagues are played in Japan. */
export function reportName(key: string): string {
  return key === CITY_LEAGUES ? 'Japan’s City Leagues' : nameFromTournamentKey(key);
}
