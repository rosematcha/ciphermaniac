/**
 * The day before an event's round 1, when the site points readers at Draft.
 * Kept apart from the schedule module so the notice's chunk carries only this.
 * @module shared/live/draftDay
 */

import type { LiveEvent } from './types';

const DAY_MS = 24 * 60 * 60 * 1000;

/** The weekday round 1 is played on, as `getUTCDay` counts: Saturday for a regional, Friday otherwise. */
const ROUND_ONE_WEEKDAY: Readonly<Record<LiveEvent['kind'], number>> = { regional: 6, international: 5, worlds: 5 };

/**
 * The day before round 1, `YYYY-MM-DD`. RK9 lists some regionals from the
 * Friday, so round 1 is the first Saturday (or Friday) on or after the first
 * listed day rather than that day itself.
 */
export function draftNoticeDay(event: LiveEvent): string {
  const first = Date.parse(`${event.firstDay}T00:00:00Z`);
  const ahead = (ROUND_ONE_WEEKDAY[event.kind] - new Date(first).getUTCDay() + 7) % 7;
  return new Date(first + (ahead - 1) * DAY_MS).toISOString().slice(0, 10);
}

/** The date at `now` in the zone, `YYYY-MM-DD`; the reader's own date without one, or with one the browser lacks. */
function localDay(now: Date, timeZone: string | undefined): string {
  const format = (zone?: string) =>
    new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  try {
    return format(timeZone);
  } catch {
    return format();
  }
}

/** The first event whose day before round 1 it is at the venue, from midnight to midnight there. */
export function draftNoticeEvent(events: readonly LiveEvent[], now: Date): LiveEvent | undefined {
  return events.find(event => localDay(now, event.timeZone) === draftNoticeDay(event));
}
