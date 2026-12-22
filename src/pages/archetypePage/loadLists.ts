/**
 * Loads every published list of one archetype.
 * The online scope merges the rolling window with the pipeline's in-person
 * pool (the current format's majors), or the last month's majors in a release
 * without one, so its tabs count in-person results beside online ones; an
 * event scope shows that event alone, or nothing when it was built before
 * `lists.json`. In person is every major or none: one that doesn't load takes
 * the venue with it, so part of the results never passes for all of them.
 */
import { formatIdFromKey, isLimitlessPlayScope } from '../../../shared/formats/registry';
import { fetchTournamentsList } from '../../lib/data/reports';
import { fetchStandardLists } from '../../lib/data/standardLists';
import { weekendOf } from '../../../shared/data/reports/standardLists';
import { decodeListIndex, fetchListIndex, isPlayEventId } from '../../lib/data/lists';
import { ONLINE } from '../../lib/data/paths';
import { getSynonymDatabase } from '../../utils/cardSynonyms';
import { majorTournaments } from '../../../shared/data/tournamentKeys';
import { normalizeArchetypeKey } from '../../../shared/data/archetypes/winRate';
import type { ListIndexPayload } from '../../../shared/data/reports/listIndex';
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

/** The scope's own source. */
function ownSource(tournament: string): Source {
  // Play-sourced formats are online events; City Leagues are played in person.
  const online = tournament === ONLINE || (formatIdFromKey(tournament) && isLimitlessPlayScope(tournament, ONLINE));
  return { tournament, venue: online ? 'online' : 'live' };
}

/** The majors the online scope counts in person, newest first. Rejects when either file that names them does. */
export async function fetchInPersonMajors(): Promise<string[]> {
  const [pool, keys] = await Promise.all([fetchStandardLists(), fetchTournamentsList()]);
  return inPersonMajors(pool?.majors, keys, Date.now());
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

/** An archetype's lists, and what the online scope couldn't load of them. */
export interface ArchetypeLists {
  lists: ArchetypeList[];
  /** The majors counted beside the online scope, newest first. */
  majors: string[];
  /** Venues with an index that didn't load; none of the venue's lists are here. */
  missing: Venue[];
  /** Lists per archetype key in the online scope, those too rare for its index included; null when it has none loaded. */
  listed: ReadonlyMap<string, number> | null;
}

/** An index that failed to load reads as undefined, and one the scope never had as null. */
const readIndex = (tournament: string) => fetchListIndex(tournament).catch(() => undefined);

/** The in-person majors with their list indexes, or null when any of it didn't load. */
async function readMajors(): Promise<{ majors: string[]; indexes: ListIndexPayload[] } | null> {
  const majors = await fetchInPersonMajors().catch(() => null);
  const indexes = await Promise.all((majors ?? []).map(readIndex));
  return majors && indexes.every(isIndex) ? { majors, indexes } : null;
}
const isIndex = (payload: ListIndexPayload | null | undefined): payload is ListIndexPayload => Boolean(payload);

function countLists({ archetypes, decks }: ListIndexPayload): Map<string, number> {
  const keys = archetypes.map(normalizeArchetypeKey);
  const counts = new Map<string, number>();
  for (const [, , , archetype] of decks) {
    const key = keys[archetype] ?? '';
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

/**
 * Every list of the archetype across the scope's sources.
 * @param tournament - The scope (the online key or an event folder)
 * @param names - The archetype's slug and label; a list matches either
 */
export async function fetchArchetypeLists(tournament: string, names: readonly string[]): Promise<ArchetypeLists> {
  const wanted = new Set(names.map(normalizeArchetypeKey));
  const pooled = tournament === ONLINE;
  const [own, beside, db] = await Promise.all([
    readIndex(tournament),
    pooled ? readMajors() : null,
    getSynonymDatabase().catch(() => null)
  ]);
  const majors = beside?.majors ?? [];
  const sources = [ownSource(tournament), ...majors.map(key => ({ tournament: key, venue: 'live' as const }))];
  const lists = [own, ...(beside?.indexes ?? [])].flatMap((payload, i) => {
    const source = sources[i];
    if (!payload) {
      return [];
    }
    return decodeListIndex(payload, db, label => wanted.has(normalizeArchetypeKey(label))).map(record => ({
      key: `${i}:${record.id}`,
      record,
      source: source.tournament,
      ...(i > 0 ? { secondary: true as const } : {}),
      // A Play-sourced format's events from off Play (EFG's Regionals) were played in person.
      venue: source.venue === 'online' && record.event && !isPlayEventId(record.event.id) ? 'live' : source.venue
    }));
  });
  // The online scope always publishes its lists, so one without them is missing too.
  const missing: Venue[] = pooled ? [...(own ? [] : ['online' as const]), ...(beside ? [] : ['live' as const])] : [];
  return { lists, majors, missing, listed: pooled && own ? countLists(own) : null };
}
