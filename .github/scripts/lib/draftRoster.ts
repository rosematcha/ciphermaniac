/**
 * Draft's featured players before round 1, from RK9's live roster
 * (`https://rk9.gg/roster/{rk9Id}`), which lists a player once their deck list
 * is in. From when the event's players file is published, six days before
 * picks open (lib/draftCards `bookDue`), the live poller looks at it every
 * three hours on the venue's clock (00:00, 03:00, ...) as lists come in, until
 * deck lists close, then once more 30 minutes after. Each
 * look chooses featured players from the listed Masters as round 1 would
 * (shared/draft/sync `chooseFeatured`, at 0-0) and adds them to
 * `draft-featured.json`; nobody featured is ever removed. Stuttgart's full
 * roster page was 5.9 MB, so it's read only on that schedule, and the file
 * keeps when it was last read, so a restarted poller doesn't read it again.
 * @module .github/scripts/lib/draftRoster
 */

import { decodeHtmlEntities } from '../../../shared/api/upcomingParser.ts';
import { isRecord } from '../../../shared/data/validate.ts';
import { DAY2_BY_KIND } from '../../../shared/draft/book.ts';
import { DAY2_SHARE } from '../../../shared/draft/cards.ts';
import {
  draftFeaturedKey,
  draftPlayersKey,
  type FeaturedFile,
  readFeatured,
  readPlayers
} from '../../../shared/draft/files.ts';
import { chooseFeatured } from '../../../shared/draft/sync.ts';
import { offsetAt, opensAt } from '../../../shared/live/draftDay.ts';
import type { LiveEvent } from '../../../shared/live/types.ts';
import type { Store } from './draftFeatured.ts';

const HOUR = 3_600_000;
const LOOK_EVERY_MS = 3 * HOUR;
const AFTER_CLOSE_MS = 30 * 60_000;
/** Deck lists close on round 1's day, so no look is due once it's over at the venue. */
const WINDOW_MS = 48 * HOUR;
/** The roster fills as lists come in, days before picks open; the players file a look needs is out this early. */
const AHEAD_MS = 6 * 24 * HOUR;
const MONTHS = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december'
];

/** When the roster was last looked at, and when deck lists close (ms), or null when no look has read it. */
export interface Look {
  at: number;
  closes: number | null;
}

export interface Roster {
  masters: { name: string; country: string }[];
  /** When deck lists close, and round 1 starts (ms), or null when the page doesn't say. */
  listsClose: number | null;
  start: number | null;
}

/** The zone's offset at `ms`; none for a zone the runtime doesn't know. */
function offsetIn(ms: number, zone: string | undefined): number {
  try {
    return offsetAt(ms, zone ?? 'UTC');
  } catch {
    return 0;
  }
}

/** A time on the venue's clock, written as if it were UTC, as the instant it is there. */
function atVenue(wall: number, zone: string | undefined): number {
  return wall - offsetIn(wall - offsetIn(wall, zone), zone);
}

/** The latest three-hour mark on the venue's clock at or before `ms`. */
function markAt(ms: number, zone: string | undefined): number {
  const local = ms + offsetIn(ms, zone);
  return ms - (((local % LOOK_EVERY_MS) + LOOK_EVERY_MS) % LOOK_EVERY_MS);
}

/**
 * When the look due at `now` was scheduled: the latest three-hour mark on the
 * venue's clock since the roster is followed (`from`), until deck lists close
 * at `closes`, then 30 minutes after they close. Null before `from`.
 */
export function lookAt(now: number, from: number, closes: number, zone?: string): number | null {
  if (now < from) {
    return null;
  }
  return now >= closes + AFTER_CLOSE_MS
    ? closes + AFTER_CLOSE_MS
    : Math.max(from, markAt(Math.min(now, closes - 1), zone));
}

/** When the roster is first followed: six days before picks open. */
const followedFrom = (event: LiveEvent) => opensAt(event) - AHEAD_MS;

/** Whether the roster is followed at `now`: from `followedFrom` until round 1's day is over at the venue. */
export function rosterFollowed(event: LiveEvent, now: number): boolean {
  return now >= followedFrom(event) && now < opensAt(event) + WINDOW_MS;
}

/** Whether a look is due: one is scheduled since the last (`lookAt`), and the roster is still followed. */
export function lookDue(event: LiveEvent, now: number, last: Look | null): boolean {
  const at = lookAt(now, followedFrom(event), last?.closes ?? Infinity, event.timeZone);
  return at !== null && rosterFollowed(event, now) && at > (last?.at ?? -Infinity);
}

/** The last look a published featured file records. */
export function lastLook(file: unknown): Look | null {
  const look = isRecord(file) ? file.look : null;
  return isRecord(look) && typeof look.at === 'number' && (look.closes === null || typeof look.closes === 'number')
    ? { at: look.at, closes: look.closes }
    : null;
}

/** A 12-hour clock time (`7:30 AM`) on a day, as ms written as UTC. */
const wallTime = (day: number[], [hour, minute, half]: string[]) =>
  Date.UTC(day[0], day[1], day[2], (Number(hour) % 12) + (half.toUpperCase() === 'PM' ? 12 : 0), Number(minute));

const CLOSE_RE = /Deck list submission closes:\s*<\/b>\s*(\d{4})-(\d{2})-(\d{2}) at (\d{1,2}):(\d{2}) ([AP]M)/i;
const START_RE = /([A-Z][a-z]+) (\d{1,2}), (\d{4}) at (\d{1,2}):(\d{2}) ([AP]M)/;

function listsCloseIn(html: string, zone: string | undefined): number | null {
  const m = CLOSE_RE.exec(html);
  return m ? atVenue(wallTime([Number(m[1]), Number(m[2]) - 1, Number(m[3])], m.slice(4)), zone) : null;
}

function startIn(html: string, zone: string | undefined): number | null {
  const m = START_RE.exec(html);
  const month = MONTHS.indexOf(m?.[1].toLowerCase() ?? '');
  return m && month >= 0 ? atVenue(wallTime([Number(m[3]), month, Number(m[2])], m.slice(4)), zone) : null;
}

const CELL_RE = /<t([dh])\b[^>]*>([\s\S]*?)<\/t\1>/gi;

const cellsOf = (row: string): string[] =>
  Array.from(row.matchAll(CELL_RE), m =>
    decodeHtmlEntities(m[2].replace(/<[^>]*>/g, ' '))
      .replace(/\s+/g, ' ')
      .trim()
  );

/** The page's Masters (names as round 1's pairings print them), and its times on the venue's clock; null when its table moved. */
export function parseRoster(html: string, zone?: string): Roster | null {
  const table = /<table\b[^>]*id="dtLiveRoster"[\s\S]*?<\/table>/i.exec(html)?.[0] ?? '';
  const [head = '', body = ''] = table.split(/<\/thead>/i);
  const labels = cellsOf(head);
  const [first, last, country, division] = ['First name', 'Last name', 'Country', 'Division'].map(l =>
    labels.indexOf(l)
  );
  if (Math.min(first, last, division) < 0) {
    return null;
  }
  const masters = body
    .split(/<tr\b/i)
    .slice(1)
    .map(cellsOf)
    .filter(cells => cells[division] === 'Masters')
    .map(cells => ({ name: `${cells[first]} ${cells[last]}`, country: (cells[country] ?? '').toUpperCase() }));
  return { masters, listsClose: listsCloseIn(html, zone), start: startIn(html, zone) };
}

/** Featured players added to those already published, who stay. */
function addFeatured(published: FeaturedFile | null, chosen: FeaturedFile): FeaturedFile {
  const known = new Set(published?.players.map(p => p.key));
  return {
    field: chosen.field,
    players: [...(published?.players ?? []), ...chosen.players.filter(p => !known.has(p.key))]
  };
}

/** Round 1's field before it's known: an estimate from day 2's size at this kind of event. */
const fieldOf = (event: LiveEvent, listed: number) =>
  Math.max(listed, Math.round(DAY2_BY_KIND[event.kind] / DAY2_SHARE));

/** When deck lists close: as the page says, or else 30 minutes before round 1. */
function closesOf(event: LiveEvent, roster: Roster): number | null {
  if (roster.listsClose === null) {
    console.warn(`${event.slug} roster: no deck-list close; using 30 minutes before round 1`);
  }
  return roster.listsClose ?? (roster.start === null ? null : roster.start - AFTER_CLOSE_MS);
}

/**
 * One look at the roster: its Masters' featured choices added to the
 * published ones, with when it looked. Skipped until the event's players file
 * is in; the file is written only once someone is featured.
 */
export async function lookAtRoster(
  event: LiveEvent,
  store: Store,
  deps: { now: number; fetchPage: (url: string) => Promise<string> }
): Promise<Look> {
  const key = draftFeaturedKey(event.slug);
  const [published, players] = await Promise.all([
    store.read<unknown>(key),
    store.read<unknown>(draftPlayersKey(event.slug))
  ]);
  const records = readPlayers(players);
  const roster = records
    ? parseRoster(await deps.fetchPage(`https://rk9.gg/roster/${event.rk9Id}`), event.timeZone)
    : null;
  if (!records || !roster) {
    console.warn(`${event.slug} roster: ${records ? 'unreadable page' : 'no players file yet'}`);
    return { at: deps.now, closes: lastLook(published)?.closes ?? null };
  }
  const look = { at: deps.now, closes: closesOf(event, roster) };
  const seats = roster.masters.map(m => ({ ...m, wins: 0, losses: 0, ties: 0, points: 0 }));
  const next = addFeatured(readFeatured(published), chooseFeatured(seats, records, fieldOf(event, seats.length)));
  if (next.players.length > 0) {
    await store.write(key, { ...next, look });
  }
  return look;
}
