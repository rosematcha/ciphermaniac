/**
 * What the Draft producer (`.github/scripts/run-draft-cards.ts`) publishes for
 * each event beside its live rounds, and how a reader checks it:
 * - `live/v1/{slug}/draft-cards.json`, the card book (./cards);
 * - `live/v1/{slug}/draft-players.json`, by seat key, the record of every
 *   player in the players index with a top cut or two day 2s, when picks open;
 * - `live/v1/{slug}/draft-featured.json`, written by the live poller from
 *   RK9's roster before round 1, and from each round once it posts: every
 *   Masters player, their record and their chances as the house prices them
 *   then (./sync `priceField`), and when the roster was last read;
 * - `live/v1/draft/lists/{rk9Id}.json`, once the event's lists are in the
 *   production release: what each card did in the top cut and day 2, each
 *   deck's lists in day 2, the top 128 and the top cut, the share of each with
 *   a list, and whether the release has the event as final.
 *
 * The lists are named by RK9's ID, not the slug, because a past event drops
 * out of the live schedule, and the release names an event by its RK9 ID.
 * @module shared/draft/files
 */

import { isRecord } from '../data/validate';
import type { ListOutcomes } from './book';
import type { CardBook } from './cards';
import type { Chances, Season } from './chances';
import { LIST_TIERS } from './event';

export const draftCardsKey = (slug: string): string => `live/v1/${slug}/draft-cards.json`;
export const draftPlayersKey = (slug: string): string => `live/v1/${slug}/draft-players.json`;
export const draftListsKey = (rk9Id: string): string => `live/v1/draft/lists/${rk9Id}.json`;
export const draftFeaturedKey = (slug: string): string => `live/v1/${slug}/draft-featured.json`;
/** The producer rewrites an event's lists for this many days after its first, so they're final after that. */
export const LISTS_DAYS = 21;

/** `draft-players.json`: events, day 2s and top cuts, by seat key. */
export interface PlayersFile {
  players: Record<string, [number, number, number]>;
}

/**
 * `draft-featured.json`: the field they were priced in, the round they were
 * priced after and whether its results were all in (none before round 1),
 * when (ms), and every player with their record and chances then, best
 * chance of the cut first. A player's markets open from it on their first
 * pick (./sync `fieldMarket`).
 */
export interface FeaturedFile {
  field: number;
  round?: number;
  complete?: boolean;
  at?: number;
  players: FieldPlayer[];
}

export type FieldPlayer = { key: string; name: string; season: Season; record?: string } & Chances;

const isNumbers = (value: unknown): value is number[] =>
  Array.isArray(value) && value.every(n => typeof n === 'number' && Number.isFinite(n));

/** A book's finish predictions, which a book may leave off. */
const isTiers = (tiers: unknown): boolean =>
  tiers === undefined || (isRecord(tiers) && LIST_TIERS.every(tier => isNumbers(tiers[tier])));

const isShare = (value: unknown): boolean => typeof value === 'number' && value >= 0 && value <= 1;

/** Deck labels with a share for each. */
const hasDecks = (value: Record<string, unknown>): boolean =>
  Array.isArray(value.decks) &&
  isNumbers(value.shares) &&
  value.decks.every(deck => typeof deck === 'string') &&
  value.decks.length === value.shares.length;

const isUnlisted = (value: unknown): boolean =>
  value === undefined || (isRecord(value) && hasDecks(value) && value.tiers !== undefined && isTiers(value.tiers));

export function readCardBook(value: unknown): CardBook | null {
  if (!isRecord(value) || !Array.isArray(value.cards)) {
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
  const revision = value.revision === undefined || typeof value.revision === 'string';
  return cards && hasDecks(value) && revision && isTiers(value.tiers) && isUnlisted(value.unlisted)
    ? (value as unknown as CardBook)
    : null;
}

/** Records by seat key, read as they're asked for. */
export type Records = Pick<ReadonlyMap<string, Season>, 'get' | 'has'>;

/**
 * The players file as records by seat key. Each row is read when it's asked
 * for: a request prices a round's top tables from eight of its four thousand
 * rows, and reading them all cost a cold isolate 3 ms of its 10.
 */
export function readPlayers(value: unknown): Records | null {
  if (!isRecord(value) || !isRecord(value.players)) {
    return null;
  }
  const rows = value.players;
  const get = (key: string): Season | undefined => {
    const row = Object.hasOwn(rows, key) ? rows[key] : undefined;
    return isNumbers(row) && row.length === 3 ? { events: row[0], day2s: row[1], topCuts: row[2] } : undefined;
  };
  return { get, has: key => get(key) !== undefined };
}

const isFeatured = (value: unknown): boolean =>
  isRecord(value) &&
  typeof value.key === 'string' &&
  typeof value.name === 'string' &&
  typeof value.day2 === 'number' &&
  typeof value.t128 === 'number' &&
  typeof value.cut === 'number' &&
  isRecord(value.season);

export function readFeatured(value: unknown): FeaturedFile | null {
  const valid =
    isRecord(value) &&
    typeof value.field === 'number' &&
    Array.isArray(value.players) &&
    value.players.every(isFeatured);
  return valid ? (value as unknown as FeaturedFile) : null;
}

const PLACES = new Set(['win', 'finals', 'top4', 'cut', 'topcut', 'top16', 'top32', 'day2']);

const isOutcome = (value: unknown): boolean =>
  value === undefined ||
  (isRecord(value) &&
    typeof value.decks === 'number' &&
    typeof value.copies === 'number' &&
    PLACES.has(String(value.placement)));

const isCoverage = (value: unknown): boolean => isRecord(value) && LIST_TIERS.every(tier => isShare(value[tier]));

const isCounts = (value: unknown): boolean =>
  isRecord(value) && Object.values(value).every(n => typeof n === 'number' && Number.isFinite(n));

const isDecks = (value: unknown): boolean => isRecord(value) && LIST_TIERS.every(tier => isCounts(value[tier]));

export function readLists(value: unknown): ListOutcomes | null {
  if (!isRecord(value) || !isRecord(value.cards) || typeof value.final !== 'boolean') {
    return null;
  }
  const counted = isDecks(value.decks) && isCoverage(value.coverage);
  const cards =
    counted && Object.values(value.cards).every(row => isRecord(row) && isOutcome(row.cut) && isOutcome(row.day2));
  return cards ? (value as unknown as ListOutcomes) : null;
}
