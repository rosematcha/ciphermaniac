/**
 * The card and archetype archive: every card and archetype any published report
 * has recorded, with the report that shows each one best.
 *
 * Search and the card/archetype pages only read the selected scope, so a card
 * that rotated out (or simply stopped being played) had no way back in. The
 * archive is the small index over every report that gives it one: search lists
 * it, and the page renders it from the report the archive names.
 *
 * Built once in the pipeline (.github/scripts/run-archive.ts) from every
 * report's master + archetype index. Pure: the caller resolves card UIDs to
 * their global canonical before handing them in, so this module needs no
 * synonym database.
 * @module shared/data/archive
 */

import { FORMAT_SCOPES, type FormatScope, formatScopeKey } from '../formats/registry';
import { parseCardUid } from './cardIdentity';
import { ONLINE_META_NAME } from './tournamentKeys';
import { isInteger, isNonEmptyString, isRecord } from './validate';

const ARCHIVE_SCHEMA_VERSION = 1;

/**
 * Events smaller than this only win a peak when nothing larger played the
 * card. A 71-deck special event that published a handful of lists would
 * otherwise outrank a 2,000-deck regional on share alone.
 */
const MIN_PEAK_DECKS = 200;

/** Decks that make a format's report, or the online one, worth opening. */
const MIN_REPORT_DECKS = 20;

/** Formats still being played, whose reports are newer than any major that dropped the card. */
const isPlayedNow = (format: FormatScope) => format.window.kind !== 'range' && format.source.kind !== 'limitless-jp';

/** Reports beside the majors, in the order they are preferred. */
const PLAYED_NOW = FORMAT_SCOPES.filter(isPlayedNow).map(format => formatScopeKey(format.id));
const CLOSED_ERAS = FORMAT_SCOPES.filter(({ window }) => window.kind === 'range').map(({ id }) => formatScopeKey(id));
const OTHER_REPORTS = [...PLAYED_NOW, ...CLOSED_ERAS, formatScopeKey('city-leagues'), ONLINE_META_NAME];

/** Eras whose archetypes can share a name with a later one and nothing else: Tyranitar, Gengar. */
const OLD_ERAS = new Set(['rspk', 'worlds-2010', 'sum-lot'].map(formatScopeKey));

interface ArchiveEntry {
  /** Index into {@link ArchivePayload.events} of the report to open. */
  open: number;
  /** Share of decks (0-100) in that report. */
  pct: number;
  /** Index into {@link ArchivePayload.events} of the latest major that played it, if any did. */
  last?: number;
}

/** One card, keyed by its global canonical print. */
export interface ArchiveCard extends ArchiveEntry {
  name: string;
  set: string;
  number: string;
  /** Set when the online report has enough decks to open from any other scope. */
  online?: true;
}

/** One archetype, keyed by its slug in the report to open. */
export interface ArchiveArchetype extends ArchiveEntry {
  name: string;
  /** Display label as of the latest major that recorded it, or its format's. */
  label: string;
  /** Its slug in the online report, set as {@link ArchiveCard.online} is. */
  online?: string;
}

export interface ArchivePayload {
  schemaVersion: number;
  /** Report keys: majors oldest first, then formats. Entries point into this list by position. */
  events: string[];
  cards: ArchiveCard[];
  archetypes: ArchiveArchetype[];
}

export interface ArchiveReportInput {
  /** Tournament key (`YYYY-MM-DD, Name`), format key, or the online report's name. */
  key: string;
  deckTotal: number;
  /** Card rows with `uid` already resolved to the global canonical; `found` counts decks. */
  cards: readonly { uid: string; pct: number; found: number }[];
  archetypes: readonly { name: string; label: string; deckCount: number | null }[];
}

/** One report's count of a card or archetype. */
interface Seen {
  report: number;
  pct: number;
  decks: number;
  /** The archetype's slug there. */
  slug: string;
}

interface Peak extends Seen {
  last: number;
  /** Whether the peak met {@link MIN_PEAK_DECKS}. */
  eligible: boolean;
}

interface Tally {
  major?: Peak;
  /** In {@link OTHER_REPORTS} order. */
  others: Seen[];
}

/**
 * Fold one major's share into a running peak. An eligible event beats any
 * ineligible one; within the same eligibility the higher share wins, and a tie
 * goes to the later event.
 */
function observe(current: Peak | undefined, seen: Seen, eligible: boolean): Peak {
  const next = { ...seen, last: seen.report, eligible };
  if (!current) {
    return next;
  }
  const replaces = eligible === current.eligible ? seen.pct >= current.pct : eligible;
  return replaces ? next : { ...current, last: seen.report };
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Highest share per canonical UID within one report (prints of a cluster can repeat). */
function reportCards({ cards }: ArchiveReportInput, report: number): Map<string, Seen> {
  const shares = new Map<string, Seen>();
  for (const { uid, pct, found } of cards) {
    // A deck or two in a 30,000-deck format rounds to a share of 0, and still counts.
    if (parseCardUid(uid) && found > 0 && pct >= (shares.get(uid)?.pct ?? 0)) {
      shares.set(uid, { report, pct, decks: found, slug: '' });
    }
  }
  return shares;
}

/** Keyed by lower-case slug: events write slugs in lower case, the other reports capitalized. */
function reportArchetypes({ archetypes, deckTotal }: ArchiveReportInput, report: number): Map<string, Seen> {
  const shares = new Map<string, Seen>();
  for (const { name, deckCount } of archetypes) {
    // "Other" gathers the unnamed decks; it is no archetype to look up.
    if (name && name.toLowerCase() !== 'other' && deckCount && deckTotal > 0) {
      shares.set(name.toLowerCase(), { report, pct: (deckCount / deckTotal) * 100, decks: deckCount, slug: name });
    }
  }
  return shares;
}

/**
 * The report a card opens on: a format still being played, then the major where
 * it peaked, then any other report with enough decks, then whichever has most.
 */
function toOpen({ major, others }: Tally, keys: readonly string[]): Seen {
  const enough = others.filter(seen => seen.decks >= MIN_REPORT_DECKS);
  return (
    enough.find(seen => PLAYED_NOW.includes(keys[seen.report])) ??
    major ??
    enough[0] ??
    others.reduce((most, seen) => (seen.decks > most.decks ? seen : most))
  );
}

/**
 * Build the archive from every published report.
 * @param majors - Each event's canonicalized card shares and archetype counts, in any order
 * @param formats - The same for the format reports and the online one, in any order
 * @returns The archive, events oldest first, cards and archetypes in name order,
 * so the file only changes when the data does
 */
export function buildArchive(
  majors: readonly ArchiveReportInput[],
  formats: readonly ArchiveReportInput[] = []
): ArchivePayload {
  const ordered = [...majors].sort((a, b) => a.key.localeCompare(b.key));
  const others = OTHER_REPORTS.flatMap(key => formats.find(format => format.key === key) ?? []);
  const reports = [...ordered, ...others];
  const keys = reports.map(report => report.key);
  const cards = new Map<string, Tally>();
  const archetypes = new Map<string, Tally>();
  const labels = new Map<string, string>();

  const count = (tallies: Map<string, Tally>, shares: Map<string, Seen>, report: ArchiveReportInput) => {
    for (const [id, seen] of shares) {
      const tally = tallies.get(id) ?? { others: [] };
      if (seen.report < ordered.length) {
        tally.major = observe(tally.major, seen, report.deckTotal >= MIN_PEAK_DECKS);
      } else {
        tally.others.push(seen);
      }
      tallies.set(id, tally);
    }
  };
  const named = reports.map(reportArchetypes);
  // A name an old era shares belongs to the later archetype.
  const later = new Set(named.flatMap((shares, index) => (OLD_ERAS.has(keys[index]) ? [] : [...shares.keys()])));
  reports.forEach((report, index) => {
    count(cards, reportCards(report, index), report);
    const shares = [...named[index]].filter(([id]) => !OLD_ERAS.has(report.key) || !later.has(id));
    count(archetypes, new Map(shares), report);
  });
  for (const { name, label } of [...others, ...ordered].flatMap(report => report.archetypes)) {
    labels.set(name.toLowerCase(), label || name);
  }

  const place = (tally: Tally) => {
    const open = toOpen(tally, keys);
    const online = tally.others.find(seen => keys[seen.report] === ONLINE_META_NAME && seen.decks >= MIN_REPORT_DECKS);
    const entry: ArchiveEntry = { open: open.report, pct: round2(open.pct) };
    if (tally.major) {
      entry.last = tally.major.last;
    }
    return { slug: open.slug, online: online?.slug, entry };
  };
  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
  const byPrint = (a: ArchiveCard, b: ArchiveCard) =>
    byName(a, b) || a.set.localeCompare(b.set) || a.number.localeCompare(b.number);
  return {
    schemaVersion: ARCHIVE_SCHEMA_VERSION,
    events: keys,
    cards: [...cards]
      .map(([uid, tally]): ArchiveCard => {
        const { online, entry } = place(tally);
        const { name, set, number } = parseCardUid(uid)!;
        return { name, set, number, ...entry, ...(online !== undefined && { online: true }) };
      })
      .sort(byPrint),
    archetypes: [...archetypes]
      .map(([id, tally]): ArchiveArchetype => {
        const { slug, online, entry } = place(tally);
        return { name: slug, label: labels.get(id)!, ...entry, ...(online && { online }) };
      })
      .sort(byName)
  };
}

/** Whether every row carries the given text fields and points at listed events. */
function areEntries(rows: unknown, text: readonly string[], eventCount: number): boolean {
  const isEvent = (value: unknown) => isInteger(value) && value >= 0 && value < eventCount;
  return (
    Array.isArray(rows) &&
    rows.every(
      row =>
        isRecord(row) &&
        text.every(field => isNonEmptyString(row[field])) &&
        isEvent(row.open) &&
        (row.last === undefined || isEvent(row.last)) &&
        Number.isFinite(row.pct)
    )
  );
}

/** Validate a fetched payload; null when it isn't one this reader understands. */
export function parseArchive(value: unknown): ArchivePayload | null {
  return isRecord(value) &&
    value.schemaVersion === ARCHIVE_SCHEMA_VERSION &&
    Array.isArray(value.events) &&
    value.events.every(isNonEmptyString) &&
    areEntries(value.cards, ['name', 'set', 'number'], value.events.length) &&
    areEntries(value.archetypes, ['name', 'label'], value.events.length)
    ? (value as unknown as ArchivePayload)
    : null;
}
