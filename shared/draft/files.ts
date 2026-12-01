/**
 * What the Draft producer (`.github/scripts/run-draft-cards.ts`) publishes for
 * each event beside its live rounds, and how a reader checks it:
 * - `live/v1/{slug}/draft-cards.json`, the card book (./cards);
 * - `live/v1/{slug}/draft-players.json`, by seat key, the record of every
 *   player in the players index with a top cut or two day 2s, when picks open;
 * - `live/v1/draft/lists/{rk9Id}.json`, once the event's lists are in the
 *   production release: the champion's deck and what each card did.
 *
 * The lists are named by RK9's ID, not the slug, because a past event drops
 * out of the live schedule, and the release names an event by its RK9 ID.
 * @module shared/draft/files
 */

import { isRecord } from '../data/validate';
import type { ListOutcomes } from './book';
import type { CardBook } from './cards';
import type { Season } from './chances';

export const draftCardsKey = (slug: string): string => `live/v1/${slug}/draft-cards.json`;
export const draftPlayersKey = (slug: string): string => `live/v1/${slug}/draft-players.json`;
export const draftListsKey = (rk9Id: string): string => `live/v1/draft/lists/${rk9Id}.json`;

/** `draft-players.json`: events, day 2s and top cuts, by seat key. */
export interface PlayersFile {
  players: Record<string, [number, number, number]>;
}

const isNumbers = (value: unknown): value is number[] =>
  Array.isArray(value) && value.every(n => typeof n === 'number' && Number.isFinite(n));

export function readCardBook(value: unknown): CardBook | null {
  if (!isRecord(value) || !Array.isArray(value.decks) || !isNumbers(value.shares) || !Array.isArray(value.cards)) {
    return null;
  }
  const cards = value.cards.every(
    card =>
      isRecord(card) &&
      typeof card.name === 'string' &&
      typeof card.set === 'string' &&
      typeof card.number === 'string' &&
      typeof card.other === 'number' &&
      isNumbers(card.copies) &&
      isNumbers(card.decks)
  );
  const decks = value.decks.every(deck => typeof deck === 'string');
  return cards && decks && value.decks.length === value.shares.length ? (value as unknown as CardBook) : null;
}

export function readPlayers(value: unknown): Map<string, Season> | null {
  if (!isRecord(value) || !isRecord(value.players)) {
    return null;
  }
  const out = new Map<string, Season>();
  for (const [key, row] of Object.entries(value.players)) {
    if (isNumbers(row) && row.length === 3) {
      const [events, day2s, topCuts] = row;
      out.set(key, { events, day2s, topCuts });
    }
  }
  return out;
}

const PLACES = new Set(['win', 'finals', 'top4', 'cut', 'topcut', 'top16', 'top32', 'day2']);

const isOutcome = (value: unknown): boolean =>
  value === undefined ||
  (isRecord(value) &&
    typeof value.decks === 'number' &&
    typeof value.copies === 'number' &&
    PLACES.has(String(value.placement)));

export function readLists(value: unknown): ListOutcomes | null {
  if (!isRecord(value) || !isRecord(value.cards) || !(value.winner === null || typeof value.winner === 'string')) {
    return null;
  }
  const cards = Object.values(value.cards).every(row => isRecord(row) && isOutcome(row.cut) && isOutcome(row.day2));
  return cards ? (value as unknown as ListOutcomes) : null;
}
