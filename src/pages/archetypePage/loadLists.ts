/**
 * Loads every published list of one archetype for the Lists tab. The online
 * scope merges the rolling window with the pipeline's in-person pool (the
 * current format's majors), falling back to the last month's majors, so the
 * tab shows in-person results beside online ones; an event scope shows that
 * event alone. Sources without a list index (snapshots, events built before
 * `lists.json`) contribute nothing rather than failing the tab.
 */
import { formatIdFromKey, isLimitlessPlayScope } from '../../../shared/formats/registry';
import { fetchTournamentsList } from '../../lib/data/reports';
import { fetchStandardLists } from '../../lib/data/standardLists';
import { weekendOf } from '../../../shared/data/reports/standardLists';
import { decodeListIndex, fetchListIndex, isPlayEventId } from '../../lib/data/lists';
import { ONLINE } from '../../lib/data/paths';
import { getSynonymDatabase } from '../../utils/cardSynonyms';
import { majorTournaments } from '../../../shared/data/tournamentKeys';
import { normalizeArchetypeName } from '../../../shared/cardUtils';
import type { ArchetypeList, Venue } from './listsModel';

/** How far back the online scope reaches for majors the pipeline's pool lacks. */
export const RECENT_MAJOR_DAYS = 30;
const DAY_MS = 86_400_000;

/**
 * Event folders dated within `days` of `now`. Folder keys lead with their
 * start date ("2026-09-18, Regional Championship Baltimore").
 */
export function recentMajors(keys: readonly string[], now: number, days = RECENT_MAJOR_DAYS): string[] {
  return majorTournaments([...keys]).filter(key => {
    const start = Date.parse(`${key.slice(0, 10)}T00:00:00Z`);
    return Number.isFinite(start) && now - start <= days * DAY_MS && start <= now;
  });
}

interface Source {
  tournament: string;
  venue: Venue;
}

async function sourcesFor(tournament: string): Promise<Source[]> {
  if (formatIdFromKey(tournament)) {
    // Play-sourced formats are online events; City Leagues are played in person.
    return [{ tournament, venue: isLimitlessPlayScope(tournament, ONLINE) ? 'online' : 'live' }];
  }
  if (tournament !== ONLINE) {
    return [{ tournament, venue: 'live' }];
  }
  // The rolling window's index loads while the pool is looked up; the fetch dedupes the later read.
  void fetchListIndex(ONLINE).catch(() => null);
  const [pool, keys] = await Promise.all([fetchStandardLists(), fetchTournamentsList().catch(() => [] as string[])]);
  const majors = inPersonMajors(pool?.majors, keys, Date.now());
  return [{ tournament: ONLINE, venue: 'online' }, ...majors.map(key => ({ tournament: key, venue: 'live' as const }))];
}

/**
 * The online scope's majors: the pipeline's pool plus any major in its span
 * published since it was built, or the last month's majors without a pool.
 * @param pool - The pool, newest first
 * @param keys - Every published event folder key
 * @param now - Clock, in ms
 */
export function inPersonMajors(pool: readonly string[] | undefined, keys: readonly string[], now: number): string[] {
  const last = pool?.at(-1);
  if (!pool || !last) {
    return recentMajors(keys, now);
  }
  const oldest = weekendOf(last.slice(0, 10));
  const inSpan = (key: string) => weekendOf(key.slice(0, 10)) >= oldest && !pool.includes(key);
  // A repeated key would load an event twice and double its weight in the picks.
  return [...new Set([...recentMajors(keys, now, Infinity).filter(inSpan), ...pool])].sort().reverse();
}

/**
 * Every list of the archetype across the scope's sources.
 * @param tournament - The scope (the online key or an event folder)
 * @param names - The archetype's slug and label; a list matches either
 */
export async function fetchArchetypeLists(tournament: string, names: readonly string[]): Promise<ArchetypeList[]> {
  const wanted = new Set(names.map(normalizeArchetypeName));
  const [sources, db] = await Promise.all([sourcesFor(tournament), getSynonymDatabase().catch(() => null)]);
  const payloads = await Promise.all(sources.map(s => fetchListIndex(s.tournament).catch(() => null)));
  return sources.flatMap((source, i) => {
    const payload = payloads[i];
    if (!payload) {
      return [];
    }
    return decodeListIndex(payload, db, label => wanted.has(normalizeArchetypeName(label))).map(record => ({
      key: `${i}:${record.id}`,
      record,
      ...(i > 0 ? { secondary: true as const } : {}),
      // A Play-sourced format's events from off Play (EFG's Regionals) were played in person.
      venue: source.venue === 'online' && record.event && !isPlayEventId(record.event.id) ? 'live' : source.venue
    }));
  });
}
