/**
 * Card picks: does a card turn up where it counts, and how surprising is it
 * when it does. Every card expected in at least about one list in two thousand
 * is offered. Any other card played online in the two weeks before, or at the
 * majors, can be found by search, priced at 0.4 of its online share plus 0.6
 * of its rate there. A card
 * expected in at least 1% of lists is a top cut pick; anything rarer is a day 2
 * pick, since a top cut appearance would be too unlikely to price.
 *
 * Odds are set when picks open, from what was known then. A card's chance of
 * being in a list is each deck's predicted share of the field, times how often
 * that deck runs it (its rate at the six majors before, and its rate among
 * every other deck's lists there for the rest). The predicted field is 0.6 of a
 * deck's average share at the last two majors plus 0.4 of its online share in
 * the two weeks before, since majors play the settled decks more than online
 * does. A deck new since those majors counts at 0.4 of its online share and one
 * whose set isn't legal yet counts as none, so Mega Rayquaza, 9% online before
 * São Paulo, prices at 4%: still enough to lift Iron Thorns ex above what past
 * majors alone would give. Picks are priced by the house, not the crowd,
 * since hundreds of cards would never get enough picks to price themselves.
 *
 * A pick is a bundle of smaller picks, each paying 1 over its own chance, so it
 * pays back about what was staked on average (less on a staple, whose deck
 * steps past every deck in the cut go unstaked): most of the
 * stake on "at least one deck", the rest on four steps of "more decks than
 * expected" and on how far the best deck running it goes. A staple pays about what was staked; a
 * rare card in several decks pays a fortune. An optional parlay on a top cut
 * pick multiplies it by the odds of the exact copy count in that best deck,
 * and a wrong count loses it. The total is capped so a fluke can't print a
 * season's worth of points.
 * @module shared/draft/cards
 */

import type { ListTier } from './event';

interface CardRow {
  name: string;
  set: string;
  number: string;
  /** Share of lists outside the tracked decks running it, at the six majors before picks open. */
  other: number;
  /** Share of lists running 1, 2, 3 or 4 copies, among lists that run it. */
  copies: number[];
  /** Share of each tracked deck (the book's `decks` order) that runs it, at the six majors before picks open. */
  decks: number[];
  /**
   * Found by search alone, not offered in the card grid: priced from online
   * play, its rate carried on `other` alone.
   */
  unlisted?: boolean;
}

/** An event's card book, `live/v1/{slug}/draft-cards.json`, as the producer writes it. */
export interface CardBook {
  /** Tracked deck labels; every other deck is one outcome after them. */
  decks: string[];
  /** Each tracked deck's icons; books built before they carried icons have none. */
  icons?: string[][];
  /** Each tracked deck's predicted share of the field, in `decks` order. */
  shares: number[];
  cards: CardRow[];
  /**
   * Each tracked deck's predicted share of day 2, the top 128 and the cut, in
   * `decks` order, for deck picks; a book without them offers none.
   */
  tiers?: Record<ListTier, number[]>;
  /**
   * Every other deck in the predicted field, found by search alone, laid out as
   * the tracked ones are. Card rates don't count them: they're among other decks.
   */
  unlisted?: UnlistedDecks;
  /** Names the book as built, so a card or deck pick placed on an older one is refused. */
  revision?: string;
}

export interface UnlistedDecks {
  decks: string[];
  icons: string[][];
  shares: number[];
  tiers: Record<ListTier, number[]>;
}

/** A book's decks, column by column: the tracked ones, or those found by search alone. */
export type DeckColumns = Pick<UnlistedDecks, 'decks' | 'shares'> & Partial<Pick<UnlistedDecks, 'icons' | 'tiers'>>;

export interface CardInfo extends CardRow {
  /** Set and number, which name the card in picks and in the lists' outcomes. */
  uid: string;
  /** The chance a list at this event runs it, as priced when picks open. */
  rate: number;
}

/** Basic energy isn't a pick; special energy is. */
const BASIC_ENERGY = /^(Grass|Fire|Water|Lightning|Psychic|Fighting|Darkness|Metal) Energy$/;

export const cardUid = (card: { set: string; number: string }): string => `${card.set} ${card.number}`;

/** Every pickable card in the book, priced from the book's one deck mix. */
export function cardList(book: CardBook): CardInfo[] {
  const otherShare = 1 - book.shares.reduce((sum, share) => sum + share, 0);
  return book.cards
    .filter(card => !BASIC_ENERGY.test(card.name))
    .map(card => ({
      ...card,
      uid: cardUid(card),
      rate: book.shares.reduce((sum, share, deck) => sum + share * (card.decks[deck] ?? 0), otherShare * card.other)
    }));
}

export type CardTier = 'cut' | 'day2';
export const CARD_TIERS: readonly CardTier[] = ['cut', 'day2'];
/** At or above this rate a card is a top cut pick; below it, a day 2 pick. */
export const CUT_TIER_PLAY = 0.01;
/**
 * The share of the field in day 2, for pricing day 2 picks before day 1 ends:
 * 18% at São Paulo, 18.6% at Stuttgart (501 of 2,698).
 */
export const DAY2_SHARE = 0.18;
export const MULTIPLIER_CAP = 250;
/**
 * A card nearly sure to be in the cut is a safe pick: priced fairly it could
 * only lose, so the house pays a small flat profit instead.
 */
const SAFE_CHANCE = 0.95;
export const SAFE_PAYS = 1.1;

export function tierOf(card: CardInfo): CardTier {
  return card.rate >= CUT_TIER_PLAY ? 'cut' : 'day2';
}

/**
 * How often a card turns up among the lists that get far, from its predicted
 * rate in the field: 1.3 × rate^1.2. Rare cards run in fewer of the lists that
 * win, so a card in 0.05% of the field reaches them at about 0.014%, a 1% card
 * at 0.5%, and a 30% staple at its full rate. Fit on nine in-person weekends,
 * Baltimore to Stuttgart, each card's average rate at the two majors before
 * against whether it reached the top cut, top 128 or day 2; all three fit the
 * same curve. Under it, cards in 0.05% to 0.1% of lists made day 2 5% of the
 * time, where the field rate alone gives 19%.
 */
export const reach = (rate: number): number => Math.min(1, 1.3 * rate ** 1.2);

/**
 * How far the best deck running the card went. Top cut picks: win, finals,
 * top4, cut. Day 2 picks: topcut, top16, top32, day2.
 */
export type Placement = 'win' | 'finals' | 'top4' | 'cut' | 'topcut' | 'top16' | 'top32' | 'day2';
/** How far up each finish is, within its tier. */
const RANK: Record<Placement, number> = { cut: 0, top4: 1, finals: 2, win: 3, day2: 0, top32: 1, top16: 2, topcut: 3 };

/** The share of the stake on each part of the bundle; they sum to 1. Most of it rides on the hit. */
const HIT_WEIGHT = 0.85;
/**
 * A plain hit always pays a little over the stake, so being right never loses
 * points. Where this floor lifts the hit, the pick has no bonus legs, as with
 * a safe pick, or a near-certain card would pay back more than was staked.
 */
export const HIT_FLOOR = 1.02;
/** The deck legs start one past the expected count, so a staple's bonus is for every deck, not for two. */
const DECK_WEIGHTS = [0.04, 0.025, 0.015, 0.01];
/** The finish legs: the placement, the seats that reach it, and its share of the stake. */
const FINISH_LEGS: Record<CardTier, { place: Placement; seats: (cut: number) => number; weight: number }[]> = {
  cut: [
    { place: 'top4', seats: () => 4, weight: 0.025 },
    { place: 'finals', seats: () => 2, weight: 0.02 },
    { place: 'win', seats: () => 1, weight: 0.015 }
  ],
  day2: [
    { place: 'top32', seats: () => 32, weight: 0.025 },
    { place: 'top16', seats: () => 16, weight: 0.02 },
    { place: 'topcut', seats: cut => cut, weight: 0.015 }
  ]
};

/** P(X = k) for k = 0..n, X ~ Binomial(n, q). */
function pmf(n: number, q: number): number[] {
  const p = Math.min(q, 0.999);
  const out = [(1 - p) ** n];
  for (let k = 1; k <= n; k += 1) {
    out.push(out[k - 1] * ((n - k + 1) / k) * (p / (1 - p)));
  }
  return out;
}

/** P(X ≥ k) for X ~ Binomial(n, q). */
export function atLeast(n: number, q: number, k: number): number {
  return Math.min(
    1,
    pmf(n, q).reduce((sum, p, i) => (i >= k ? sum + p : sum), 0)
  );
}

/** The chance that k decks drawn at random from n seats include one of the top `seats`. */
function reaches(n: number, seats: number, k: number): number {
  let none = 1;
  for (let i = 0; i < k; i += 1) {
    none *= Math.max(0, n - seats - i) / (n - i);
  }
  return 1 - none;
}

/** What a leg pays per point on it: fair, 1 over its chance, capped. */
const odds = (chance: number, weight: number) =>
  chance > 0 ? Math.min(MULTIPLIER_CAP, weight / chance) : MULTIPLIER_CAP;

export interface CardOdds {
  /** Pays for a hit: one deck, no finish. */
  hit: number;
  /** Added when at least this many decks run it. */
  decks: { decks: number; x: number }[];
  /** Added when the best deck running it gets this far. */
  finish: { place: Placement; x: number }[];
}

/** The posted odds for a card: the hit and every bonus on top of it, as multiples of the stake. */
export function cardOdds(card: CardInfo, sizes: { cut: number; day2: number }): CardOdds {
  if (isSafe(card, sizes)) {
    return { hit: SAFE_PAYS, decks: [], finish: [] };
  }
  const tier = tierOf(card);
  const n = tier === 'cut' ? sizes.cut : sizes.day2;
  const q = reach(card.rate);
  const p = pmf(n, q);
  const first = Math.max(2, Math.floor(n * q) + 1);
  const tail = (k: number) => p.reduce((sum, pk, i) => (i >= k ? sum + pk : sum), 0);
  const finishChance = (seats: number) => p.reduce((sum, pk, k) => sum + pk * reaches(n, seats, k), 0);
  const hit = odds(tail(1), HIT_WEIGHT);
  if (hit < HIT_FLOOR) {
    return { hit: HIT_FLOOR, decks: [], finish: [] };
  }
  return {
    hit,
    decks: DECK_WEIGHTS.map((weight, i) => ({ decks: first + i, x: odds(tail(first + i), weight) })).filter(
      leg => leg.decks <= n
    ),
    finish: FINISH_LEGS[tier].map(leg => ({
      place: leg.place,
      x: odds(finishChance(leg.seats(sizes.cut)), leg.weight)
    }))
  };
}

/** The most posted odds pay per point staked: every leg landing, times the parlay's multiplier `x`, capped. */
export function mostFrom(posted: CardOdds, x = 1): number {
  const legs = [...posted.decks, ...posted.finish].reduce((sum, leg) => sum + leg.x, posted.hit);
  return Math.min(MULTIPLIER_CAP, legs * x);
}

/** The most a pick can pay per point staked: every leg landing, times the parlay if taken, capped. */
export function maxMultiplier(card: CardInfo, sizes: { cut: number; day2: number }, exact?: number): number {
  return mostFrom(cardOdds(card, sizes), exact === undefined ? 1 : exactMultiplier(card, exact));
}

/** Whether the card is a safe pick: a top cut pick at least one cut deck all but surely runs. */
export function isSafe(card: CardInfo, sizes: { cut: number; day2: number }): boolean {
  return tierOf(card) === 'cut' && atLeast(sizes.cut, reach(card.rate), 1) >= SAFE_CHANCE;
}

/** The parlay prices any count seen as at least this common, so it multiplies by ×20 at most. */
const EXACT_FLOOR = 0.05;

/** The odds of an exact copy count, for the parlay leg. */
export function exactMultiplier(card: CardInfo, copies: number): number {
  const share = card.copies[copies - 1] ?? 0;
  // A count that's all but certain still can't make the parlay pay less than the plain pick.
  return share > 0 ? Math.max(1, 1 / Math.max(share, EXACT_FLOOR)) : 0;
}

export interface CardOutcome {
  /** Decks in the cut (or day 2) running the card. */
  decks: number;
  placement: Placement;
  /** Copies in the best-placed deck running it. */
  copies: number;
}

/**
 * What a hit pays per point staked, from the odds posted when it was picked
 * and the parlay's multiplier (1 without one); 0 for a miss or a wrong parlay.
 */
export function paysFrom(posted: CardOdds, outcome: CardOutcome, exact?: { copies: number; x: number }): number {
  if (outcome.decks === 0 || (exact !== undefined && exact.copies !== outcome.copies)) {
    return 0;
  }
  const total =
    posted.hit +
    posted.decks.reduce((sum, leg) => (outcome.decks >= leg.decks ? sum + leg.x : sum), 0) +
    posted.finish.reduce((sum, leg) => (RANK[outcome.placement] >= RANK[leg.place] ? sum + leg.x : sum), 0);
  return Math.min(MULTIPLIER_CAP, total * (exact?.x ?? 1));
}

/** What a hit pays per point staked; 0 for a miss or a wrong parlay. */
export function payoutMultiplier(
  card: CardInfo,
  sizes: { cut: number; day2: number },
  outcome: CardOutcome,
  exact?: number
): number {
  const parlay = exact === undefined ? undefined : { copies: exact, x: exactMultiplier(card, exact) };
  return paysFrom(cardOdds(card, sizes), outcome, parlay);
}
