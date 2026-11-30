/**
 * Words and numbers the Draft screens show, worked out from the book.
 * @module src/pages/draft/view
 */

import { prices, shownPrice } from '../../../shared/draft/lmsr';
import { type Book, HOUSE_STAKE, type Market, type Pick } from './book';
import { inCut, swissRound } from './event';
import { DAY1_ROUNDS, DECKS, OTHER_DECK, SWISS_ROUNDS } from './sim';

export const EVENT_NAME = 'Sample Regional Championship';
const COUNT = new Intl.NumberFormat('en-US');

export function points(n: number): string {
  return COUNT.format(n);
}

export function deckName(index: number): string {
  return index === OTHER_DECK ? 'Any other deck' : DECKS[index].name;
}

export function deckIcons(index: number): string[] {
  return index === OTHER_DECK ? [] : DECKS[index].icons;
}

const CUT_ROUNDS = ['Quarterfinals', 'Semifinals', 'Final'];

/** The top cut round in play or paired. */
export function cutRoundName(event: Book['event']): string {
  return CUT_ROUNDS[event.cut.length - 1] ?? 'Top 8';
}

/** Where the event stands, in one line. */
export function eventStatus(book: Book): string {
  const { event } = book;
  const round = swissRound(event);
  const day =
    round <= DAY1_ROUNDS ? `Day 1, round ${round} of ${DAY1_ROUNDS}` : `Day 2, round ${round} of ${SWISS_ROUNDS}`;
  if (event.phase === 'pre') {
    return 'Starts Saturday at 9 am';
  }
  if (event.phase === 'done') {
    return 'Final complete';
  }
  if (inCut(event)) {
    return `${cutRoundName(event)} ${event.phase === 'playing' ? 'in play' : 'paired'}`;
  }
  if (event.phase === 'overnight') {
    return 'Day 1 complete';
  }
  if (event.phase === 'paired') {
    return `${day} paired`;
  }
  return event.phase === 'playing' ? `${day} in play` : `${day} complete`;
}

/** What the replay's one button does next. */
export function nextStepLabel(book: Book): string {
  const { event } = book;
  const round = swissRound(event);
  if (event.phase === 'pre' || event.phase === 'between') {
    return round >= SWISS_ROUNDS ? 'Pair the top 8' : `Pair round ${round + 1}`;
  }
  if (event.phase === 'overnight') {
    return 'Pair day 2';
  }
  if (event.phase === 'paired') {
    return inCut(event) ? `Start the ${cutRoundName(event).toLowerCase()}` : `Start round ${round}`;
  }
  if (event.phase === 'playing') {
    return inCut(event) ? `Finish the ${cutRoundName(event).toLowerCase()}` : `Finish round ${round}`;
  }
  return 'Event over';
}

/** The market's current chances, as the whole numbers the board shows. */
export function shownPrices(market: Market): number[] {
  return prices(market.q, market.b).map(shownPrice);
}

/** Points the price moved since the market opened. */
export function changeSinceOpen(market: Market, outcome: number): number {
  return shownPrices(market)[outcome] - prices(market.q0, market.b).map(shownPrice)[outcome];
}

export function picksOn(book: Book, market: string, outcome?: number): Pick[] {
  return book.picks.filter(p => p.market === market && (outcome === undefined || p.outcome === outcome));
}

export function settledNet(book: Book): number {
  const house = book.house.result === 'won' ? HOUSE_STAKE : 0;
  const cards = book.cardPicks.reduce((sum, p) => (p.result ? sum + (p.paid ?? 0) - p.stake : sum), house);
  return book.picks.reduce((sum, p) => {
    if (p.result === 'won') {
      return sum + p.payout - p.charge;
    }
    if (p.result === 'lost') {
      return sum - p.charge;
    }
    return sum;
  }, cards);
}

/** A share of the wallet as a quick stake: rounded to 5 under 100 and to 10 from 100, and no more than `cap`. */
function shareOf(balance: number, share: number, cap: number): number {
  const unit = balance * share < 100 ? 5 : 10;
  return Math.min(cap, Math.round((balance * share) / unit) * unit);
}

/** Quick stakes: 5%, 10% and 25% of the wallet. */
export function quickStakes(balance: number, cap = Infinity): number[] {
  return [...new Set([0.05, 0.1, 0.25].map(share => shareOf(balance, share, cap)))].filter(n => n > 0);
}

/** A new pick opens at the 10% quick stake, so one press of Place pick never goes all-in. */
export function openingStake(balance: number, cap = Infinity): number {
  return shareOf(balance, 0.1, cap);
}

/** Whether a hit at the least multiplier pays more than the stake; payouts round down, so small stakes may not. */
export const gains = (stake: number, least: number) => Math.floor(stake * least) > stake;

/** The smallest stake a hit at this multiplier pays more than. */
export function leastGaining(least: number): number {
  const n = Math.ceil(1 / (least - 1));
  return gains(n, least) ? n : n + 1;
}

/** A card pick opens at the 10% stake, or at the least stake that can gain if that is more and fits. */
export function cardOpeningStake(balance: number, room: number, least: number): number {
  const opening = openingStake(balance, room);
  const gaining = Math.max(opening, leastGaining(least));
  return gaining <= Math.min(balance, room) ? gaining : opening;
}

/** The change since opening, blank while it hasn't moved. */
export function change(n: number): string {
  return n === 0 ? '' : signed(n);
}

export function signed(n: number): string {
  return n > 0 ? `+${points(n)}` : n < 0 ? `−${points(-n)}` : '0';
}
