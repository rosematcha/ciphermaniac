/**
 * Words and numbers the Draft screens show, worked out from the book.
 * @module src/pages/draft/view
 */

import {
  boardCardGate,
  CLOSED,
  deckGate,
  type Gate,
  gate,
  type Market,
  type Pick,
  type Wallet
} from '../../../shared/draft/book';
import { type EventState, type Phase, phaseAt, structureOf } from '../../../shared/draft/event';
import { prices, shownPrice } from '../../../shared/draft/lmsr';
import { shortName } from '../../../shared/live/eventName';

const COUNT = new Intl.NumberFormat('en-US');

/** Whether the season has come in: until it does, a board doesn't know if picks are open. */
export const seasonIn = (store: { book: () => { parts: readonly unknown[] } }): boolean =>
  store.book().parts.length > 0;

export function points(n: number): string {
  return COUNT.format(n);
}

/** The fractional odds bookmakers quote, shortest first. */
const ODDS_LADDER: readonly [number, number][] = (
  '1/50 1/33 1/25 1/20 1/16 1/14 1/12 1/10 1/9 1/8 2/15 1/7 2/13 1/6 2/11 1/5 2/9 1/4 2/7 3/10 1/3 4/11 2/5 4/9 1/2 ' +
  '8/15 4/7 8/13 4/6 8/11 4/5 5/6 10/11 1/1 21/20 11/10 6/5 5/4 11/8 6/4 13/8 7/4 15/8 2/1 9/4 5/2 11/4 3/1 10/3 ' +
  '7/2 4/1 9/2 5/1 11/2 6/1 13/2 7/1 15/2 8/1 9/1 10/1 11/1 12/1 14/1 16/1 18/1 20/1 25/1 33/1 40/1 50/1 66/1 ' +
  '80/1 100/1 125/1 150/1 200/1'
)
  .split(' ')
  .map(odds => odds.split('/').map(Number) as [number, number]);

/**
 * A payout multiple as fractional odds, profit to stake: ×4.2 is 3/1. The
 * longest odds on the bookmakers' ladder it pays at least, so the odds never
 * promise more than the multiple pays.
 */
export function fractionalOdds(x: number): [number, number] {
  const paid = ODDS_LADDER.filter(([to, over]) => to / over <= x - 1 + 1e-9);
  return paid[paid.length - 1] ?? ODDS_LADDER[0];
}

/** A figure that can be small, to a tenth under ten and whole above, rounded down; `<0.1` above zero. */
export function tenths(n: number): string {
  if (n > 0 && n < 0.1) {
    return '<0.1';
  }
  return n < 10 ? (Math.floor(n * 10) / 10).toFixed(1) : points(Math.floor(n));
}

/** Figures at each board event, the first with its unit; on a board, each named by its event (`names`, the first event's first). */
function atEach(figures: readonly string[], unit: string, names: readonly string[]): string {
  const at = (i: number) => (figures.length > 1 ? ` at ${shortName(names[i] ?? '')}` : '');
  return figures.map((figure, i) => `${figure}${i === 0 ? unit : ''}${at(i)}`).join(', ');
}

/** About what a deck pick pays a copy at each board event (book `perCopy`): `about 1.2 a copy`. */
export const perCopyText = (rates: readonly number[], names: readonly string[]): string =>
  `about ${atEach(rates.map(tenths), ' a copy', names)}`;

/** The lists a settled deck pick counted at each board event: `90 copies`. */
export const copiesText = (made: readonly number[], names: readonly string[]): string =>
  atEach(made.map(points), made[0] === 1 ? ' copy' : ' copies', names);

/** How often a card is played, as a whole percent, `<1%` below one. */
export function playRate(play: number): string {
  return play < 0.01 ? '<1%' : `${Math.round(play * 100)}%`;
}

const DAY = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });

/** When an event starts; the date keeps to one line, so a narrow head breaks before it rather than inside it. */
const starts = (day: string) => `Starts ${DAY.format(new Date(`${day}T00:00:00Z`)).replaceAll(' ', '\u00a0')}`;

/** A top cut round's phase, once it's paired; any later is complete. */
const STAGE_PHASE: Partial<Record<Phase, string>> = { paired: 'paired', playing: 'in play' };

/** Where the event stands, in one line. */
export function eventStatus(event: EventState | null, firstDay: string | undefined, now: number): string {
  if (!event) {
    return firstDay ? starts(firstDay) : '';
  }
  const phase = phaseAt(event, now);
  const { day1, swiss } = structureOf(event);
  const { round } = event;
  const day = round <= day1 ? `Day 1, round ${round} of ${day1}` : `Day 2, round ${round} of ${swiss}`;
  if (phase === 'pre') {
    return starts(event.firstDay);
  }
  if (phase === 'done') {
    return 'Final complete';
  }
  if (event.stage) {
    return `${event.stage} ${STAGE_PHASE[phase] ?? 'complete'}`;
  }
  if (phase === 'overnight') {
    return 'Day 1 complete';
  }
  if (phase === 'paired') {
    return `${day} paired`;
  }
  return phase === 'playing' ? `${day} in play` : `${day} complete`;
}

/** The events a board's deck and card picks are on: its first event and the rest of its weekend. */
export const boardEvents = (event: EventState | null): number => 1 + (event?.with?.length ?? 0);

/**
 * A pick control's `data-pick` key, `{event}:{market}:{outcome}`, by event
 * too since two events on a board can share a table; without an outcome, the
 * start every outcome's key shares.
 */
export const pickKey = (event: EventState | null, market: string, outcome?: number): string =>
  `${event?.slug ?? ''}:${market}:${outcome ?? ''}`;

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

/** Whether deck picks are open: until round 1 pairs at any of the board's events. */
export const deckGateOf = (store: { book: () => { events: readonly EventState[] } }): Gate =>
  deckGate(store.book().events);

/** Whether card picks are open: until round 1 starts at any of the board's events. */
export function cardGateOf(store: {
  book: () => { event: EventState | null; events: readonly EventState[] };
  now: () => number;
}): Gate {
  const { event, events } = store.book();
  return event ? boardCardGate(events, store.now()) : CLOSED;
}

/** The market's current chances, as the whole numbers the board shows. */
export function shownPrices(market: Market): number[] {
  return prices(market.q, market.b).map(shownPrice);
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
export function cardOpeningStake(balance: number, least: number): number {
  const opening = openingStake(balance);
  const gaining = Math.max(opening, leastGaining(least));
  return gaining <= balance ? gaining : opening;
}

export function signed(n: number): string {
  return n > 0 ? `+${points(n)}` : n < 0 ? `−${points(-n)}` : '0';
}

/** Whether players' decks show: from day 2's second round pairing, so they can't steer picks before then. */
export const decksShown = (event: { round: number; field: number } | null): boolean =>
  event !== null && event.round >= structureOf(event).day1 + 2;
