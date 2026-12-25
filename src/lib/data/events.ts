/**
 * Per-tournament event data: participants, and the day-2 conversion statistics
 * read from the prebuilt conversion index.
 * @module src/lib/data/events
 */

import { dataClient } from './client';
import { tournamentPath } from './paths';
import { itemUid, parseCardUid } from '../../../shared/data/cardIdentity.js';
import type { TournamentParticipant } from '../../types';
import { fetchMaster, type MasterPayload } from './reports';
import type { ConversionCounts, LegacyConversionIndex } from '../../../shared/data/reports/conversion.js';

const { fetchJsonOptional } = dataClient;

// --- Player data (per-tournament only) ---

export function fetchParticipants(tournament: string): Promise<TournamentParticipant[] | null> {
  return fetchJsonOptional<TournamentParticipant[]>(`${tournamentPath(tournament)}/players.json`);
}

export interface Day2CardStat {
  uid: string;
  name: string;
  set: string;
  number: string;
  /** Decks playing this card on Day 1 */
  day1Count: number;
  /** Of those, how many were piloted by a player who made Day 2 */
  day2Count: number;
  /** day2Count / day1Count * 100 */
  conversion: number;
}

/**
 * Precomputed Day 1 → Day 2 conversion counts for one tournament
 * (`conversion.json`, built by the pipeline), keyed by canonical card UID so they
 * line up with master.json. Absent when no deck made Day 2.
 */
export function fetchConversionIndex(tournament: string): Promise<LegacyConversionIndex | null> {
  return fetchJsonOptional<LegacyConversionIndex>(`${tournamentPath(tournament)}/conversion.json`);
}

/** Map canonical UID → display name/set/number from the (canonicalized) master report. */
function buildDisplayMap(master: MasterPayload): Map<string, { name: string; set: string; number: string }> {
  const display = new Map<string, { name: string; set: string; number: string }>();
  for (const item of master.items) {
    display.set(itemUid(item), {
      name: item.name,
      set: item.set ?? '',
      number: String(item.number ?? '')
    });
  }
  return display;
}

/** Resolve display fields for a UID, falling back to parsing `Name::SET::NUMBER`. */
function displayForUid(
  uid: string,
  display: Map<string, { name: string; set: string; number: string }>
): { name: string; set: string; number: string } | null {
  const hit = display.get(uid);
  if (hit) {
    return hit;
  }
  return parseCardUid(uid);
}

/**
 * Compute per-card Day 1 → Day 2 conversion for a single tournament.
 *
 * The pipeline precomputes `conversion.json` (per-UID day1/day2 counts), so the
 * multi-MB decks.json is never downloaded for this. Returns null when the
 * tournament has no Day 2 cut — Online Meta in particular has no single cut, so
 * callers should not invoke this for that key.
 */
export async function fetchDay2CardStats(tournament: string): Promise<Day2CardStat[] | null> {
  const conversion = await fetchConversionIndex(tournament);
  if (!conversion || conversion.day2Total === 0) {
    return null;
  }
  const entries = Object.entries(conversion.cards);
  if (entries.length === 0) {
    return null;
  }
  return statsFor(entries, buildDisplayMap(await fetchMaster(tournament)));
}

/**
 * One stat per card, in input order. A card missing from master (rare — typically
 * dropped by canonicalization) falls back to parsing its UID.
 */
function statsFor(
  counts: Iterable<[string, ConversionCounts]>,
  display: Map<string, { name: string; set: string; number: string }>
): Day2CardStat[] {
  const out: Day2CardStat[] = [];
  for (const [uid, c] of counts) {
    const d = displayForUid(uid, display);
    if (!d) {
      continue;
    }
    out.push({
      uid,
      name: d.name,
      set: d.set,
      number: d.number,
      day1Count: c.day1,
      day2Count: c.day2,
      conversion: c.day1 > 0 ? (c.day2 / c.day1) * 100 : 0
    });
  }
  return out;
}
