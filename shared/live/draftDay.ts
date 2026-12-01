/**
 * The day before an event's round 1, when the site points readers at Draft.
 * Kept apart from the schedule module so the notice's chunk carries only this.
 * @module shared/live/draftDay
 */

import { shortName } from './eventName';
import type { LiveEvent } from './types';

const DAY_MS = 24 * 60 * 60 * 1000;

/** The weekday round 1 is played on, as `getUTCDay` counts: Saturday for a regional, Friday otherwise. */
const ROUND_ONE_WEEKDAY: Readonly<Record<LiveEvent['kind'], number>> = { regional: 6, international: 5, worlds: 5 };

/** Round 1's day, as ms at its UTC midnight. */
function roundOne(event: Pick<LiveEvent, 'firstDay' | 'kind'>): number {
  const first = Date.parse(`${event.firstDay}T00:00:00Z`);
  return first + ((ROUND_ONE_WEEKDAY[event.kind] - new Date(first).getUTCDay() + 7) % 7) * DAY_MS;
}

const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/**
 * The day before round 1, `YYYY-MM-DD`. RK9 lists some regionals from the
 * Friday, so round 1 is the first Saturday (or Friday) on or after the first
 * listed day rather than that day itself.
 */
export function draftNoticeDay(event: Pick<LiveEvent, 'firstDay' | 'kind'>): string {
  return dayOf(roundOne(event) - DAY_MS);
}

/** The Saturday of the weekend round 1 is played on: events that share it are one Draft board. */
export function weekendOf(event: Pick<LiveEvent, 'firstDay' | 'kind'>): string {
  const day = roundOne(event);
  return dayOf(day + ((6 - new Date(day).getUTCDay() + 7) % 7) * DAY_MS);
}

type Placed = Pick<LiveEvent, 'slug' | 'firstDay' | 'kind'>;

/** Board order: by first day, then slug. */
export const boardOrder = (a: Placed, b: Placed): number =>
  a.firstDay.localeCompare(b.firstDay) || a.slug.localeCompare(b.slug);

/** The events on a weekend's board in board order; the first, its lead, carries the picks they share. */
export function boardOf<T extends Placed>(events: readonly T[], weekend: string): T[] {
  return events.filter(event => weekendOf(event) === weekend).sort(boardOrder);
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

/** The zone's offset from UTC at `ms`, in ms, from the `GMT+10:00` form the runtime names it by. */
export function offsetAt(ms: number, timeZone: string): number {
  const name = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' }).format(ms);
  const [, sign, hours, minutes] = /GMT([+-])(\d\d):?(\d\d)?/.exec(name) ?? [];
  return sign ? (sign === '-' ? -1 : 1) * (Number(hours) * 60 + Number(minutes ?? 0)) * 60_000 : 0;
}

/**
 * When picks open: midnight at the venue on the day before round 1, when the
 * notice goes up. Without a zone the runtime knows, midnight at the widest
 * offset ahead of UTC, so the reader's own day never shows the notice early.
 */
export function opensAt(event: Pick<LiveEvent, 'firstDay' | 'kind' | 'timeZone'>): number {
  const day = Date.parse(`${draftNoticeDay(event)}T00:00:00Z`);
  try {
    const zone = event.timeZone ?? '';
    // Midnight there is the day less the offset; read the offset again at that instant, in case it changed overnight.
    return day - offsetAt(day - offsetAt(day, zone), zone);
  } catch {
    return day - 14 * 60 * 60 * 1000;
  }
}

/**
 * The first event whose day before round 1 it is at the venue, from midnight
 * to midnight there, once its board is open: picks open with the board's lead,
 * so an event in an earlier zone than its lead waits for it.
 */
export function draftNoticeEvent(events: readonly LiveEvent[], now: Date): LiveEvent | undefined {
  return events.find(
    event =>
      now.getTime() >= opensAt(boardOf(events, weekendOf(event))[0]) &&
      localDay(now, event.timeZone) === draftNoticeDay(event)
  );
}

/** What the notice names: `draftNoticeEvent`, or on a weekend board every event on it, by `shortName`. */
export function draftNoticeName(events: readonly LiveEvent[], now: Date): string | undefined {
  const event = draftNoticeEvent(events, now);
  const board = event ? boardOf(events, weekendOf(event)) : [];
  return board.length > 1 ? board.map(e => shortName(e.name)).join(' and ') : event?.name;
}
