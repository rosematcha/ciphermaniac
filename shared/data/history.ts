/**
 * Where else a card or deck is played: the other formats that play it, and its
 * share at every major. Built beside the archive (.github/scripts/lib/history.ts)
 * into one file per card set, `reports/history/<SET>.json`, and one for the
 * decks, `reports/history/decks.json`. Cards go by their global canonical print.
 * @module shared/data/history
 */

import { isInteger, isNonEmptyString, isRecord } from './validate';

export const HISTORY_SCHEMA_VERSION = 1;

/** A share of decks: how many, and the percent of the report they are. */
export interface HistoryShare {
  decks: number;
  /** 0-100, rounded to two places. */
  pct: number;
}

/** A deck that plays the card, or a card the deck plays only there. */
export interface HistoryCompanion {
  name: string;
  /** A deck's sprites. */
  icons?: string[];
  /** A card's print in that report. */
  set?: string;
  number?: string;
}

/** The card or deck in one format. */
export interface HistoryRow extends HistoryShare {
  /** Report key: a format's, or the online report's name. */
  key: string;
  /** A deck's slug in that report. */
  slug?: string;
  /** Copies most of its decks run: one count, or two when neither is a majority. */
  copies?: number[];
  /** Set when every deck runs that count. */
  always?: true;
  /** Events the deck won. */
  wins?: number;
  /** City Leagues only: its share of the online report, for comparison. */
  online?: HistoryShare;
  with?: HistoryCompanion[];
}

export interface HistoryEntry {
  /** Majors that played it, oldest first: an index into {@link HistoryFile.events} and its decks there. */
  majors: [event: number, decks: number][];
  rows: HistoryRow[];
  /** Reports where another deck goes by the same name. */
  apart?: string[];
}

export interface HistoryFile {
  schemaVersion: number;
  /** Majors oldest first, with the decks counted at each. */
  events: [key: string, decks: number][];
  /** Cards by number, or decks by lower-case slug. */
  entries: Record<string, HistoryEntry>;
}

const isPair = (value: unknown): value is unknown[] => Array.isArray(value) && value.length === 2;

function isEntry(value: unknown, eventCount: number): boolean {
  return (
    isRecord(value) &&
    Array.isArray(value.majors) &&
    value.majors.every(row => isPair(row) && row.every(isInteger) && Number(row[0]) < eventCount) &&
    Array.isArray(value.rows) &&
    value.rows.every(row => isRecord(row) && isNonEmptyString(row.key) && Number.isFinite(row.pct))
  );
}

/** Validate a fetched payload; null when it isn't one this reader understands. */
export function parseHistory(value: unknown): HistoryFile | null {
  if (!isRecord(value) || value.schemaVersion !== HISTORY_SCHEMA_VERSION || !isRecord(value.entries)) {
    return null;
  }
  const { events, entries } = value;
  return Array.isArray(events) &&
    events.every(event => isPair(event) && isNonEmptyString(event[0]) && isInteger(event[1])) &&
    Object.values(entries).every(entry => isEntry(entry, events.length))
    ? (value as unknown as HistoryFile)
    : null;
}
