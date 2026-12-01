/**
 * Words and numbers the Draft screens show, worked out from the book.
 * @module src/pages/draft/view
 */

import { CLOSED, type Gate, gate, type Market, type Pick, type Wallet } from '../../../shared/draft/book';
import { type EventState, phaseAt, structureOf } from '../../../shared/draft/event';
import { prices, shownPrice } from '../../../shared/draft/lmsr';

const COUNT = new Intl.NumberFormat('en-US');

export function points(n: number): string {
  return COUNT.format(n);
}

const DAY = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });

/** Where the event stands, in one line. */
export function eventStatus(event: EventState | null, firstDay: string | undefined, now: number): string {
  if (!event) {
    return firstDay ? `Starts ${DAY.format(new Date(`${firstDay}T00:00:00Z`))}` : '';
  }
  const phase = phaseAt(event, now);
  const { day1, swiss } = structureOf(event);
  const { round } = event;
  const day = round <= day1 ? `Day 1, round ${round} of ${day1}` : `Day 2, round ${round} of ${swiss}`;
  if (phase === 'pre') {
    return `Starts ${DAY.format(new Date(`${event.firstDay}T00:00:00Z`))}`;
  }
  if (phase === 'done') {
    return 'Final complete';
  }
  if (event.stage) {
    return `${event.stage} ${phase === 'playing' ? 'in play' : 'paired'}`;
  }
  if (phase === 'overnight') {
    return 'Day 1 complete';
  }
  if (phase === 'paired') {
    return `${day} paired`;
  }
  return phase === 'playing' ? `${day} in play` : `${day} complete`;
}

/** Why a pick wasn't saved: the server failed a signed-in one, this browser's storage a local one. */
export function unsavedText(signedIn: boolean): string {
  return signedIn
    ? "The pick didn't go through, so nothing was charged. Try again."
    : "This browser couldn't save the pick, so nothing was charged. Try again.";
}

/** Whether a market takes picks now; nothing does without an event. */
export function gateOf(store: { book: () => { event: EventState | null }; now: () => number }, market?: Market): Gate {
  const { event } = store.book();
  return event && market ? gate(event, market, store.now()) : CLOSED;
}

/** The market's current chances, as the whole numbers the board shows. */
export function shownPrices(market: Market): number[] {
  return prices(market.q, market.b).map(shownPrice);
}

/** Points the price moved since the market opened. */
export function changeSinceOpen(market: Market, outcome: number): number {
  return shownPrices(market)[outcome] - prices(market.q0, market.b).map(shownPrice)[outcome];
}

export function picksOn(wallet: Wallet, slug: string, market: string, outcome?: number): Pick[] {
  return wallet.picks.filter(
    p => p.slug === slug && p.market === market && (outcome === undefined || p.outcome === outcome)
  );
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
