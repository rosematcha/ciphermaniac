/**
 * One archetype's rounds at the majors the online scope counts beside its own.
 * Kept apart from loadLists, whose lazy chunk would otherwise pull the shared
 * matchup readers out of the entry and grow the first load.
 */
import { fetchArchetypes, normalizeArchetypeKey } from '../../lib/data/archetypes';
import { fetchArchetypeRounds } from '../../lib/data/matchups';
import type { ArchetypeRoundsPayload } from '../../../shared/data/reports/archetypeRounds';
import type { ArchetypeIndexEntry } from '../../types';

/** One major beside the online scope: its archetypes, and this one's rounds (null when nobody played it there). */
export interface MajorMatchups {
  tournament: string;
  index: ArchetypeIndexEntry[];
  rounds: ArchetypeRoundsPayload | null;
}

/**
 * The archetype's rounds at every one of `majors`. Rejects when any of them
 * doesn't load. An event names its files in lower case where the online scope
 * doesn't, so each event's own index says which file is the archetype's.
 * @param majors - The event folder keys
 * @param slug - The archetype's slug in the online scope
 */
export function fetchMajorsMatchups(majors: readonly string[], slug: string): Promise<MajorMatchups[]> {
  const wanted = normalizeArchetypeKey(slug);
  return Promise.all(
    majors.map(async tournament => {
      const index = await fetchArchetypes(tournament);
      const entry = index.find(e => normalizeArchetypeKey(e.label) === wanted);
      const rounds = entry ? await fetchArchetypeRounds(tournament, entry.name) : null;
      if (entry && !rounds) {
        throw new Error(`No ${entry.name} rounds in ${tournament}`);
      }
      return { tournament, index, rounds };
    })
  );
}
