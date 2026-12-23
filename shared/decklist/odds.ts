/**
 * Exact chances for a list's opening seven and six prizes, over the hands a player keeps: one with
 * no card that can start is shuffled back.
 * @module shared/decklist/odds
 */

export const HAND = 7;
export const PRIZES = 6;

/** C(n, k); 0 when there aren't k to choose. */
function choose(n: number, k: number): number {
  if (k < 0 || k > n) {
    return 0;
  }
  let ways = 1;
  for (let i = 1; i <= k; i++) {
    ways = (ways * (n - k + i)) / i;
  }
  return ways;
}

/** Chance that seven of `deck` cards hold none of `wanted`. */
const missesAll = (deck: number, wanted: number): number => choose(deck - wanted, HAND) / choose(deck, HAND);

/** Chance that an opening hand has nothing to start with and goes back. */
export const mulliganOdds = missesAll;

export interface CardOdds {
  /** At least one copy in the opening hand. */
  opened: number;
  /** Every copy in the prizes. */
  prized: number;
}

/**
 * @param deck - Cards in the list
 * @param starters - How many of them can start the game
 * @param copies - Copies of the card asked about
 * @param starts - Whether that card is itself one that can start
 * @returns null when no hand can be kept
 */
export function cardOdds(deck: number, starters: number, copies: number, starts: boolean): CardOdds | null {
  const kept = 1 - missesAll(deck, starters);
  if (!(kept > 0)) {
    return null;
  }
  // Hands with neither the card nor a starter were never kept, so they don't count as a miss.
  const missed = missesAll(deck, copies) - missesAll(deck, starts ? starters : starters + copies);
  // With every copy prized, the hand is any seven of the other cards.
  const allPrized = choose(PRIZES, copies) / choose(deck, copies);
  const keptWithout = 1 - missesAll(deck - copies, starts ? starters - copies : starters);
  return { opened: 1 - missed / kept, prized: copies > PRIZES ? 0 : (allPrized * keptWithout) / kept };
}
