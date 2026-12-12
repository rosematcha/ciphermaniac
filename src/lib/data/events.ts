/**
 * Per-tournament event data: participants, decklists, and the day-2 conversion
 * statistics derived from them.
 *
 * Day-2 stats come from the prebuilt conversion index when the event has one
 * and are computed from raw decks otherwise, so older events keep working
 * without the producer having backfilled them.
 * @module src/lib/data/events
 */

import { formatIdFromKey } from '../../../shared/formats/registry';
import { dataClient } from './client';
import { ONLINE, tournamentPath } from './paths';
import {
  cardUidOrName,
  getCanonicalCardFromData,
  itemUid,
  parseCardUid,
  type SynonymDatabase
} from '../../../shared/data/cardIdentity.js';
import { getSynonymDatabase } from '../../utils/cardSynonyms';
import type { TournamentParticipant } from '../../types';
import { fetchMaster, type MasterPayload } from './reports';
import { normalizeArchetypeName } from '../../../shared/cardUtils.js';
import type { ConversionCounts, LegacyConversionIndex } from '../../../shared/data/reports/conversion.js';

const { fetchJsonOptional } = dataClient;

// --- Player data (per-tournament only) ---

export function fetchParticipants(tournament: string): Promise<TournamentParticipant[] | null> {
  return fetchJsonOptional<TournamentParticipant[]>(`${tournamentPath(tournament)}/players.json`);
}

interface DeckCardRecord {
  count: number;
  name: string;
  set?: string;
  number?: string;
  category?: string;
  evolutionInfo?: string;
  fullType?: string;
}
export interface DeckRecord {
  id: string;
  deckId: string;
  player: string;
  playerId: string;
  country?: string;
  placement?: number;
  archetype: string;
  archetypeId: string;
  cards: DeckCardRecord[];
  /** Whether this deck's pilot made the Day 2 cut. */
  madePhase2?: boolean;
  /** Whether this deck's pilot made top cut. */
  madeTopCut?: boolean;
}

function fetchDecks(tournament: string): Promise<DeckRecord[] | null> {
  return fetchJsonOptional<DeckRecord[]>(`${tournamentPath(tournament)}/decks.json`);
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
 * line up with master.json. Absent for events ingested before the file existed
 * (callers fall back to computing from decks.json).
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
 * Fast path: the pipeline precomputes `conversion.json` (per-UID day1/day2
 * counts) so we avoid downloading the multi-MB decks.json. Falls back to the
 * decks-based computation for events generated before that file existed (404).
 * Returns null when the tournament has no Day 2 cut — Online Meta in particular
 * has no single cut, so callers should not invoke this for that key.
 */
export async function fetchDay2CardStats(tournament: string): Promise<Day2CardStat[] | null> {
  const conversion = await fetchConversionIndex(tournament);
  if (conversion) {
    return day2CardStatsFromConversion(conversion, tournament);
  }
  return day2CardStatsFromDecks(tournament);
}

async function day2CardStatsFromConversion(
  conversion: LegacyConversionIndex,
  tournament: string
): Promise<Day2CardStat[] | null> {
  if (conversion.day2Total === 0) {
    return null;
  }
  const entries = Object.entries(conversion.cards);
  if (entries.length === 0) {
    return null;
  }
  return statsFor(entries, buildDisplayMap(await fetchMaster(tournament)));
}

async function day2CardStatsFromDecks(tournament: string): Promise<Day2CardStat[] | null> {
  const [decks, master, db] = await Promise.all([
    fetchDecks(tournament),
    fetchMaster(tournament),
    getSynonymDatabase()
  ]);
  if (!decks || decks.length === 0) {
    return null;
  }
  // If no deck claims madePhase2, the tournament probably never reached a cut
  // (or the flag isn't populated yet) — nothing meaningful to render.
  if (!decks.some(d => d.madePhase2)) {
    return null;
  }

  // master.json items are already canonicalized — use them as the source of
  // truth for display name/set/number so the graphic matches the rest of the
  // site.
  const display = buildDisplayMap(master);

  const counts = new Map<string, ConversionCounts>();
  for (const deck of decks) {
    for (const uid of deckUids(deck, db)) {
      const entry = counts.get(uid) ?? { day1: 0, day2: 0 };
      counts.set(uid, entry);
      entry.day1 += 1;
      entry.day2 += deck.madePhase2 === true ? 1 : 0;
    }
  }

  return statsFor(counts, display);
}

/** The canonical cards a deck runs, each once even when listed under two printings. */
function deckUids(deck: DeckRecord, db: SynonymDatabase | null): Set<string> {
  const uids = new Set<string>();
  for (const card of deck.cards) {
    if (!card.set || card.number === undefined || card.number === null || card.number === '') {
      continue;
    }
    // Deck cards carry RAW printings (`TWM/95`) while the synonym database
    // keys UIDs zero-padded (`TWM/095`) — 547 of its 2,295 entries have a
    // leading zero. Interpolating the fields directly missed every one of
    // them, so a card played as two printings counted as two rows here.
    const rawUid = cardUidOrName(card.name ?? '', card.set, card.number);
    uids.add(db ? getCanonicalCardFromData(db, rawUid) : rawUid);
  }
  return uids;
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

/** Load a deck subset without storing a second copy of event deck bodies. */
export async function fetchArchetypeDecks(tournament: string, archetypeBase: string): Promise<DeckRecord[] | null> {
  // The online meta and the formats publish one deck shard per archetype.
  if (tournament === ONLINE || formatIdFromKey(tournament)) {
    return fetchJsonOptional<DeckRecord[]>(
      `${tournamentPath(tournament)}/archetypes/${encodeURIComponent(archetypeBase)}/decks.json`
    );
  }
  const decks = await fetchDecks(tournament);
  const normalizedBase = normalizeArchetypeName(archetypeBase);
  return decks?.filter(deck => normalizeArchetypeName(deck.archetype) === normalizedBase) ?? null;
}
