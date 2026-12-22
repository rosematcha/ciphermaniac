/**
 * Where else a card or deck is played (`reports/history/`, see
 * shared/data/history). Optional: a release built before the files existed has
 * none, and the page then has no History.
 * @module src/lib/data/history
 */

import { dataClient } from './client';
import { parseCardUid } from '../../../shared/data/cardIdentity';
import { type HistoryEntry, type HistoryFile, parseHistory } from '../../../shared/data/history';

export interface PlayHistory {
  /** What a deck's majors file it under; a card's number. */
  id: string;
  events: HistoryFile['events'];
  entry: HistoryEntry;
}

async function fetchHistory(file: string, id: string): Promise<PlayHistory | null> {
  const path = `/reports/history/${encodeURIComponent(file)}.json`;
  const payload = parseHistory(await dataClient.fetchJsonOptional<unknown>(path).catch(() => null));
  const entry = payload?.entries[id];
  return payload && entry ? { id, events: payload.events, entry } : null;
}

/** The history of a card, by its global canonical UID. */
export async function fetchCardHistory(uid: string): Promise<PlayHistory | null> {
  const print = parseCardUid(uid);
  return print ? fetchHistory(print.set, print.number) : null;
}

/** The history of a deck, by its slug in any report. */
export function fetchDeckHistory(slug: string): Promise<PlayHistory | null> {
  return fetchHistory('decks', slug.toLowerCase());
}
