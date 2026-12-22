/** Which majors the online scope counts in person. */
import { weekendOf } from '../../../shared/data/reports/standardLists';
import { majorTournaments } from '../../../shared/data/tournamentKeys';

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
