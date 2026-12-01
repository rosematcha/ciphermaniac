/**
 * A Draft board: the events whose round 1 falls on the same weekend, played
 * as one. Atlanta and Sydney, January 16-17, are the first. The board's first
 * event (by first day, then slug) carries its deck market, card picks and
 * house offer; each event keeps its own featured players and top tables, and
 * those picks settle at their own event.
 *
 * A deck or card pick applies to every event on the board and pays the
 * average of what it would pay at each: a card in one top cut and not the
 * other pays half its hit. Both are priced on the events' predicted fields,
 * averaged by player count (`boardBook`). The board's shared picks close as
 * soon as they would at any of its events: deck picks when round 1 pairs at
 * any of them (book `deckGate`), card picks when it starts (`boardCardGate`).
 * @module shared/draft/board
 */

import { boardOf, boardOrder, weekendOf } from '../live/draftDay';
import type { LiveEvent, LiveEventKind } from '../live/types';
import { DAY2_BY_KIND } from './book';
import { type CardBook, cardUid } from './cards';
import { LIST_TIERS, type ListTier } from './event';

type Row = CardBook['cards'][number];

/** How long after its last day starts (UTC) an event stays the board Draft follows. */
const FOLLOWED_MS = 36 * 3_600_000;

/** The board Draft follows at `now`: the first scheduled event not yet past, and the others on its weekend. */
export function nextBoard(events: readonly LiveEvent[], now: number): LiveEvent[] {
  const next = [...events].sort(boardOrder).find(e => now < Date.parse(`${e.lastDay}T00:00:00Z`) + FOLLOWED_MS);
  return next ? boardOf(events, weekendOf(next)) : [];
}

/** Leaderboard places for figures ranked highest first: tied figures share the first one's place. */
export function places(ranked: readonly number[]): number[] {
  const out: number[] = [];
  ranked.forEach((figure, i) => out.push(i > 0 && ranked[i - 1] === figure ? out[i - 1] : i + 1));
  return out;
}

const otherOf = (book: CardBook) => 1 - book.shares.reduce((sum, share) => sum + share, 0);

/** The chance a list at the book's event runs the card. */
const rateIn = (book: CardBook, row: Row) =>
  book.shares.reduce((sum, share, deck) => sum + share * (row.decks[deck] ?? 0), otherOf(book) * row.other);

interface Part {
  book: CardBook;
  /** The event's share of the board's players. */
  weight: number;
  rows: Map<string, Row>;
}

/** A card's rows averaged over the events: each deck's rate by that deck's players, copies by the lists running it. */
function boardCard(uid: string, parts: readonly Part[], board: { decks: string[]; shares: number[] }): Row {
  const held = parts.flatMap(p => {
    const row = p.rows.get(uid);
    return row ? [{ ...p, row, rate: p.weight * rateIn(p.book, row) }] : [];
  });
  const first = held[0].row;
  const other = 1 - board.shares.reduce((sum, share) => sum + share, 0);
  const deckRate = (label: string, d: number) => {
    const players = held.reduce((sum, h) => {
      const i = h.book.decks.indexOf(label);
      return i < 0 ? sum : sum + h.weight * h.book.shares[i] * (h.row.decks[i] ?? 0);
    }, 0);
    return board.shares[d] > 0 ? players / board.shares[d] : 0;
  };
  const otherRate = held.reduce((sum, h) => sum + h.weight * otherOf(h.book) * h.row.other, 0);
  const running = held.reduce((sum, h) => sum + h.rate, 0);
  const copies = first.copies.map((count, k) =>
    running > 0 ? held.reduce((sum, h) => sum + h.rate * (h.row.copies[k] ?? 0), 0) / running : count
  );
  return { ...first, other: other > 0 ? otherRate / other : 0, copies, decks: board.decks.map(deckRate) };
}

/** Each deck's share at every event, by its board weight; a deck an event's book doesn't track counts nothing there. */
function averaged(parts: readonly Part[], decks: readonly string[], shares: (book: CardBook) => number[] | undefined) {
  return decks.map(label =>
    parts.reduce((sum, p) => {
      const i = p.book.decks.indexOf(label);
      return i < 0 ? sum : sum + p.weight * (shares(p.book)?.[i] ?? 0);
    }, 0)
  );
}

/** Each finish's predicted shares, averaged the same way; none unless every book has them. */
function boardTiers(parts: readonly Part[], decks: readonly string[]): CardBook['tiers'] {
  if (!parts.every(p => p.book.tiers)) {
    return undefined;
  }
  const tier = (t: ListTier) => averaged(parts, decks, book => book.tiers?.[t]);
  return Object.fromEntries(LIST_TIERS.map(t => [t, tier(t)])) as Record<ListTier, number[]>;
}

/**
 * One card book for the board: each deck's share, its predicted share of each
 * finish and each card's rates averaged over the events' books by their
 * expected player counts, so a card's chance of being in a list is the
 * average of its chance at each event, weighted the same way. Player counts aren't known when picks open,
 * so each event counts as its kind's usual field (an international draws more
 * than a regional); two regionals count alike.
 */
export function boardBook(books: readonly CardBook[], kinds: readonly LiveEventKind[]): CardBook {
  if (books.length === 1) {
    return books[0];
  }
  const total = kinds.reduce((sum, kind) => sum + DAY2_BY_KIND[kind], 0);
  const parts = books.map((book, i) => ({
    book,
    weight: DAY2_BY_KIND[kinds[i]] / total,
    rows: new Map(book.cards.map(row => [cardUid(row), row]))
  }));
  const decks = [...new Set(books.flatMap(b => b.decks))];
  const shares = averaged(parts, decks, book => book.shares);
  const icons = decks.map(label => {
    const from = books.find(b => b.decks.includes(label));
    return from?.icons?.[from.decks.indexOf(label)] ?? [];
  });
  const uids = [...new Set(parts.flatMap(p => [...p.rows.keys()]))];
  const revision = books.map(b => b.revision ?? '').join('');
  const cards = uids.map(uid => boardCard(uid, parts, { decks, shares }));
  return { decks, icons, shares, tiers: boardTiers(parts, decks), cards, revision };
}
