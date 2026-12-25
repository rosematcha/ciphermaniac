/**
 * The shape check for the matchups in one archetype's `trends.json` from a
 * rolling scope. `fetchArchetypeMatchupsOnline` (./matchups) loads this module beside the download, so the
 * check stays out of the first page load.
 * @module src/lib/data/archetypeTrends
 */

import {
  checkFields,
  type FieldSpec,
  isFiniteInRange,
  isNonEmptyString,
  isRecord,
  required
} from '../../../shared/data/validate';

/**
 * One opponent's head-to-head record as stored in the online meta. Unlike the
 * majors file, `winRate` here is `wins / total` (ties excluded from the numerator,
 * included in the denominator) — recompute as `(wins + ties/2)/total` if you want
 * the ties-as-half convention the majors file uses.
 */
export interface OnlineMatchupRecord {
  opponent: string;
  wins: number;
  losses: number;
  ties: number;
  total: number;
  winRate: number;
}

const tally = isFiniteInRange(0, Number.POSITIVE_INFINITY);
const MATCHUP: FieldSpec = {
  opponent: required(isNonEmptyString, 'a label'),
  wins: required(tally, 'a count'),
  losses: required(tally, 'a count'),
  ties: required(tally, 'a count'),
  total: required(tally, 'a count'),
  winRate: required(tally, 'a rate')
};

/** The fields that fail `spec`, with `path`; none when the record passes. */
function problems(value: unknown, path: string, spec: FieldSpec): string[] {
  const errors: string[] = [];
  checkFields(isRecord(value) ? value : {}, path, spec, errors);
  return errors;
}

/**
 * Check a raw `trends.json` and keep the matchups that read cleanly, with the
 * problems logged. Files published before December 2026 also hold daily card
 * counts, which are ignored.
 * @param raw - The parsed JSON body
 * @returns Opponent label to record; null when the file has no matchups
 */
export function parseArchetypeMatchups(raw: unknown): Record<string, OnlineMatchupRecord> | null {
  const matchups = isRecord(raw) ? raw.matchups : undefined;
  if (matchups === undefined || matchups === null) {
    return null;
  }
  const entries = Object.entries(isRecord(matchups) ? matchups : {});
  const found = entries.map(([label, record]) => problems(record, `matchups.${label}`, MATCHUP));
  const errors = isRecord(matchups) ? found.flat() : ['matchups: an object'];
  if (errors.length) {
    console.warn(`[archetypeTrends] ${errors.slice(0, 5).join('; ')}`);
  }
  return Object.fromEntries(entries.filter((_, index) => !found[index].length)) as Record<string, OnlineMatchupRecord>;
}
