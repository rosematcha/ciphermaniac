/**
 * The archetype Lists tab's standard lists, worked out once in the pipeline.
 *
 * Two things the browser can't cheaply know on its own: which majors make up
 * the in-person pool (that needs the set catalog's legality dates), and who
 * first took each 60 to a top 8 (that needs every major's lists). The pipeline
 * writes both into `reports/standard-lists.json`.
 *
 * Schema: `{ schemaVersion, majors, credits }`
 * - `majors`: event folder keys in the pool, newest first.
 * - `credits`: {@link listKey} of a 60 -> its earliest top 8, as
 *   `[event, date, player, placement, players, eventId]`.
 *
 * IMPORTANT: This module is isomorphic. Do not add environment-specific
 * dependencies or the set catalog here.
 * @module shared/data/reports/standardLists
 */

import { cardUid, getCanonicalCardFromData, type SynonymDatabase } from '../cardIdentity.js';
import { isRecord } from '../validate';
import type { ListIndexPayload } from './listIndex';

export const STANDARD_LISTS_SCHEMA_VERSION = 1;

/** Weekends of majors the pool always spans, so a new format never starts empty. */
const MIN_WEEKENDS = 2;
/** The finish a 60 needs before it earns credit. */
const CREDIT_CUT = 8;
const DAY_MS = 86_400_000;

/** `[event, date (YYYY-MM-DD), player, placement, players (0 unknown), event id as list indexes carry it]` */
export type ListCredit = [
  event: string,
  date: string,
  player: string,
  placement: number,
  players: number,
  eventId: string
];

export interface StandardListsPayload {
  schemaVersion: number;
  majors: string[];
  credits: Record<string, ListCredit>;
}

/**
 * A key for one exact 60: each card's identity (canonical UID, or the name for
 * cards without a print) and its count, printings of one card folded, as the
 * Lists tab's Same 60 groups them.
 */
export function listKey(slots: Iterable<[identity: string, count: number]>): string {
  const text = [...slots]
    .map(([identity, count]) => `${count} ${identity}`)
    .sort()
    .join('\n');
  // cyrb53: 53 bits keeps collisions out of reach for a few thousand 60s.
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/** A real calendar date as YYYY-MM-DD. */
const isDate = (date: string): boolean =>
  /^\d{4}-\d{2}-\d{2}$/.test(date) && new Date(Date.parse(`${date}T00:00:00Z`) || 0).toISOString().startsWith(date);

/** A folder key leading with a real date. */
const isDateKey = (key: string): boolean => key.slice(10, 12) === ', ' && isDate(key.slice(0, 10));

/** The Sunday closing the weekend an event starts on, so one weekend's events count once. */
export function weekendOf(start: string): string {
  const day = Date.parse(`${start}T00:00:00Z`);
  return new Date(day + ((7 - new Date(day).getUTCDay()) % 7) * DAY_MS).toISOString().slice(0, 10);
}

/**
 * The in-person pool: majors played since the current format began, reaching
 * back into the last one until they span {@link MIN_WEEKENDS} weekends.
 * @param keys - Major event folder keys, which lead with their start date
 * @param today - ISO date
 * @param since - ISO date the current format's newest set turned legal
 */
export function poolMajors(keys: readonly string[], today: string, since: string): string[] {
  const dated = keys.filter(key => isDateKey(key) && key.slice(0, 10) <= today);
  const weekends = [...new Set(dated.map(key => weekendOf(key.slice(0, 10))))].sort().reverse();
  const current = new Set(dated.filter(key => key.slice(0, 10) >= since).map(key => weekendOf(key.slice(0, 10))));
  const kept = new Set(weekends.slice(0, Math.max(MIN_WEEKENDS, current.size)));
  return dated
    .filter(key => kept.has(weekendOf(key.slice(0, 10))))
    .sort()
    .reverse();
}

/** Each top-8 row of one event as a credit, keyed by its 60. */
function topEight(key: string, lists: ListIndexPayload, synonyms: SynonymDatabase | null) {
  // Identities the way the browser decodes them (src/lib/data/lists), so keys match.
  const identities = lists.cards.map(([name, set, number]) => {
    const uid = set && number ? cardUid(name, set, number) : null;
    return (uid && getCanonicalCardFromData(synonyms, uid)) || name;
  });
  return lists.decks
    .filter(row => row[2] > 0 && row[2] <= CREDIT_CUT)
    .map(([player, , placement, , event, , pairs]) => {
      const slots = new Map<string, number>();
      for (let i = 0; i + 1 < pairs.length; i += 2) {
        // Skipped as the browser's decoder skips it, so both sides key the same 60.
        const identity = identities[pairs[i]];
        if (identity === undefined) {
          continue;
        }
        slots.set(identity, (slots.get(identity) ?? 0) + pairs[i + 1]);
      }
      // The list index writes '' for an unknown name or date, and keeps any date text it got; the folder key carries both.
      const [id = '', name, date, players = 0] = lists.events[event] ?? [];
      const day = date && isDate(date) ? date : key.slice(0, 10);
      const credit: ListCredit = [name || key.slice(12), day, player, placement, players, id];
      return { key: listKey(slots), credit };
    });
}

/**
 * Credit every 60 that reached a top 8 to its earliest one: the first date,
 * then the better finish, then the bigger field, across every event. Ties
 * settle by event and player, so the file only changes when the data does.
 * @param events - Each major's folder key and its `lists.json`
 * @param synonyms - The card synonym database the site serves
 */
export function buildCredits(
  events: readonly { key: string; lists: ListIndexPayload }[],
  synonyms: SynonymDatabase | null
): Record<string, ListCredit> {
  const rows = events
    .flatMap(({ key, lists }) => topEight(key, lists, synonyms))
    .sort(
      (a, b) =>
        a.credit[1].localeCompare(b.credit[1]) ||
        a.credit[3] - b.credit[3] ||
        b.credit[4] - a.credit[4] ||
        a.credit[0].localeCompare(b.credit[0]) ||
        a.credit[2].localeCompare(b.credit[2])
    );
  const credits: Record<string, ListCredit> = {};
  for (const row of rows) {
    credits[row.key] ??= row.credit;
  }
  return credits;
}

const CREDIT_SHAPE = ['string', 'string', 'string', 'number', 'number', 'string'];

const isCredit = (value: unknown): value is ListCredit =>
  Array.isArray(value) &&
  value.length === CREDIT_SHAPE.length &&
  value.every((v, i) => typeof v === CREDIT_SHAPE[i]) &&
  isDate(value[1] as string) &&
  Number.isInteger(value[3]) &&
  value[3] >= 1 &&
  value[3] <= CREDIT_CUT &&
  // 0 is a field size the list index doesn't know.
  Number.isInteger(value[4]) &&
  (value[4] === 0 || value[4] >= value[3]);

/** Validate a fetched payload; null when it isn't one this reader understands. */
export function parseStandardLists(value: unknown): StandardListsPayload | null {
  if (
    !isRecord(value) ||
    value.schemaVersion !== STANDARD_LISTS_SCHEMA_VERSION ||
    !Array.isArray(value.majors) ||
    !value.majors.every(key => typeof key === 'string' && isDateKey(key)) ||
    !isRecord(value.credits) ||
    !Object.values(value.credits).every(isCredit)
  ) {
    return null;
  }
  return value as unknown as StandardListsPayload;
}
