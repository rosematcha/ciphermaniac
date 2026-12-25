/**
 * Tournament-scoped serving reports: the catalog, per-event metadata, and the
 * master card report.
 * @module src/lib/data/reports
 */

import { dataClient } from './client';
import { canonicalizeReportCached } from './compat';
import { ONLINE, tournamentPath } from './paths';
import { getSynonymDatabase } from '../../utils/cardSynonyms';
import type { EventMeta } from '../../../shared/data/contracts/types';
import type { CardItem } from '../../types';
import {
  formatIdFromKey,
  FORMATS_INDEX_PATH,
  formatScopeKey,
  type FormatsIndex,
  type FormatsIndexEntry
} from '../../../shared/formats/registry';
import { isNonEmptyString, isRecord } from '../../../shared/data/validate';
import { BANLIST_FILE, type BannedPrint, type FormatBanlist } from '../../../shared/formats/banlist';

const { fetchJson, fetchJsonOptional } = dataClient;

export interface MasterPayload {
  deckTotal: number;
  items: CardItem[];
  /**
   * Present only on "rolling canonical" artifacts: historical events whose
   * card-facing payloads were rebaked so card UIDs key by the event-date
   * canonical print (a variant UID from the same synonym cluster) instead of
   * today's global canonical. Its presence tells the read-time canonicalizer to
   * leave the items untouched — they're already build-time merged, and re-mapping
   * would rewrite the period-correct rolling print to the current global one.
   */
  canonicalizedAt?: string;
}

/**
 * Tournament list. Sorted by R2 already (recent first). Includes `ONLINE_META_NAME`
 * as the first entry in our wrapper, so the selector always offers the rolling meta.
 */
export async function fetchTournamentsList(): Promise<string[]> {
  const list = await fetchJson<string[]>('/reports/tournaments.json');
  // Make sure online meta is first if not already in the list.
  if (!list.includes(ONLINE)) {
    return [ONLINE, ...list];
  }
  return list;
}

export interface MajorWinner {
  player: string;
  deck: string | null;
}

/**
 * Winners of the newest majors, keyed by tournament. Empty when the release
 * predates `winners.json` or the file can't be read; entries that aren't a
 * player name and an optional deck are dropped.
 */
export async function fetchMajorWinners(): Promise<Record<string, MajorWinner>> {
  const raw = await fetchJsonOptional<unknown>('/reports/winners.json').catch(() => null);
  if (!isRecord(raw)) {
    return {};
  }
  const out: Record<string, MajorWinner> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (isRecord(value) && isNonEmptyString(value.player)) {
      out[key] = { player: value.player, deck: isNonEmptyString(value.deck) ? value.deck : null };
    }
  }
  return out;
}

/**
 * The published non-Standard formats, or an empty list when none are published
 * yet (a release built before the format producer has no root for them).
 */
export async function fetchFormatsList(): Promise<FormatsIndexEntry[]> {
  try {
    const index = await fetchJsonOptional<FormatsIndex>(`/${FORMATS_INDEX_PATH}`);
    return index?.formats ?? [];
  } catch {
    return [];
  }
}

/**
 * A format's banned prints, or none: a scope that isn't a format, a format with
 * no ban list, and a list that can't be read all show no ban.
 */
export async function fetchFormatBanlist(key: string): Promise<BannedPrint[]> {
  if (!formatIdFromKey(key)) {
    return [];
  }
  try {
    const banlist = await fetchJsonOptional<FormatBanlist>(`${tournamentPath(key)}/${BANLIST_FILE}`);
    return banlist?.prints ?? [];
  } catch {
    return [];
  }
}

/** Every scope key the site can show: the online meta, majors, and the published formats. */
export async function fetchScopeKeys(): Promise<string[]> {
  const [tournaments, formats] = await Promise.all([fetchTournamentsList(), fetchFormatsList()]);
  return [...tournaments, ...formats.map(format => formatScopeKey(format.id))];
}

/** A major's own details: its name, date and player count. */
export function fetchMeta(tournament: string): Promise<EventMeta> {
  return fetchJson<EventMeta>(`${tournamentPath(tournament)}/meta.json`);
}

export async function fetchMaster(tournament: string = ONLINE): Promise<MasterPayload> {
  const [raw, db] = await Promise.all([
    fetchJson<MasterPayload>(`${tournamentPath(tournament)}/master.json`),
    getSynonymDatabase()
  ]);
  return canonicalizeReportCached(raw, db);
}
