/**
 * Draft's book: markets, the season wallet and every rule a pick follows (when
 * each market takes picks, quotes held to a market version, settlement, the
 * house offer). The server runs it for signed-in seasons and is the only place
 * prices are set; a local season runs the same rules in the browser against
 * the server's published markets, without moving them. All functions are pure.
 *
 * Four kinds of market:
 * - deck: which deck wins. Open until round 3's results post.
 * - player and day2: does a featured player make the top 8, or day 2. Open
 *   before round 1 and between rounds: top 8 until the cut, day 2 until day 2
 *   pairs. The house opens each from the player's record and moves it to a
 *   fair price from the standings in the same change that reopens it (see
 *   ./chances).
 * - match: who wins a top table. Open for a few minutes after the round pairs.
 *
 * And card picks, priced by the house from the event's card book (see
 * ./cards): does a card make the top cut, or for rare cards day 2, with
 * bonuses for how many decks run it and how far they go. Open until round 1
 * starts. Each keeps the odds it was placed at.
 * @module shared/draft/book
 */

import {
  type CardBook,
  type CardInfo,
  cardOdds,
  type CardOdds,
  type CardOutcome,
  type CardTier,
  DAY2_SHARE,
  exactMultiplier,
  isSafe,
  MULTIPLIER_CAP,
  paysFrom,
  SAFE_STAKE,
  tierOf
} from './cards';
import type { Season } from './chances';
import { type EventState, inCut, phaseAt, structureOf, swissPlayed } from './event';
import { fill, quote, type Quote, seed } from './lmsr';

export const START_BALANCE = 1000;
export const HOUSE_STAKE = 200;
export const HOUSE_AT_MOST = 200;
export const DECK_ID = 'deck';
/** Deck picks close once this round's results post. */
export const EARLY_CLOSE_ROUND = 3;
export const FEATURED_PLAYERS = 24;
export const MATCH_TABLES = 4;
/** The house offer's card. */
export const HOUSE_CARD = "Boss's Orders";

/**
 * Each kind's depth `b` and opening floor. The deck market is deep enough that
 * a 1,000-point pick moves any deck at most 10 points from any price, since
 * that move is under `1 − e^(−1000 / (100 · b))`.
 */
export const LIQUIDITY: Record<MarketKind, { b: number; floor: number }> = {
  deck: { b: 100, floor: 0.02 },
  player: { b: 15, floor: 0.03 },
  day2: { b: 15, floor: 0.03 },
  match: { b: 15, floor: 0.1 }
};

/** `player` is a featured player making the top 8; `day2` the same player making day 2. */
export type MarketKind = 'deck' | 'player' | 'day2' | 'match';

export interface Market {
  id: string;
  kind: MarketKind;
  /** Deck: each outcome's deck. Player and day 2: the player. Match: both seats, outcome 0 first. */
  names: string[];
  /** Deck: each outcome's icons. */
  icons?: string[][];
  /** Player, day 2 and match markets: each seat's key (shared/live/view `seatKey`) and record, W-L-T. */
  keys?: string[];
  records?: string[];
  /** Match markets: the round, the table, and the top cut round's name (`Top 8`, `Final`) in the cut. */
  round?: number;
  table?: number;
  stage?: string;
  /** Player and day 2 markets: the record the house prices them from. */
  season?: Season;
  b: number;
  q: number[];
  /** Shares at opening, for the change since opening. */
  q0: number[];
  version: number;
  status: 'open' | 'settled' | 'void';
  result?: number;
  /** Match markets: picks placed from this time (ms) are refunded, since the table's result may have been out. */
  voidAfter?: number;
}

/** What a pick was on, kept with it so it reads the same after its event. */
export interface About {
  kind: MarketKind;
  names: string[];
  round?: number;
  table?: number;
  stage?: string;
}

export interface Pick {
  id: number;
  slug: string;
  market: string;
  about: About;
  outcome: number;
  shares: number;
  charge: number;
  payout: number;
  average: number;
  at: number;
  result?: 'won' | 'lost' | 'refunded';
}

/** A house-priced card pick, with the odds it was placed at. */
export interface CardPick {
  id: number;
  slug: string;
  /** The card's set and number. */
  card: string;
  name: string;
  tier: CardTier;
  stake: number;
  odds: CardOdds;
  /** The exact-count parlay leg, if taken: the count and what it multiplies by. */
  exact?: { copies: number; x: number };
  /** A safe pick, which shares the event's safe limit. */
  safe: boolean;
  at: number;
  result?: 'won' | 'lost';
  /** What it paid, once settled. */
  paid?: number;
  /** What happened, once settled: decks running it, the best finish, copies in that deck. */
  outcome?: CardOutcome;
}

/** The house offer taken at an event. */
export interface HousePick {
  slug: string;
  /** The house card's set and number at that event. */
  card: string;
  result?: 'won' | 'lost';
}

/** A season's wallet: the balance and every pick, across its events. */
export interface Wallet {
  season: string;
  balance: number;
  picks: Pick[];
  cardPicks: CardPick[];
  house: HousePick[];
}

export const newWallet = (season: string): Wallet => ({
  season,
  balance: START_BALANCE,
  picks: [],
  cardPicks: [],
  house: []
});

export function openMarket(kind: MarketKind, id: string, chances: number[], extra: Partial<Market> = {}): Market {
  const { b, floor } = LIQUIDITY[kind];
  const q = seed(chances, b, floor);
  return { id, kind, names: [], b, q, q0: q, version: 0, status: 'open', ...extra };
}

/** The deck market, opening on the card book's deck mix. */
export function deckMarket(book: CardBook): Market {
  const { decks, shares } = book;
  const chances = [...shares, Math.max(0, 1 - shares.reduce((sum, share) => sum + share, 0))];
  const icons = [...decks.map((_, i) => book.icons?.[i] ?? []), []];
  return openMarket('deck', DECK_ID, chances, { names: [...decks, 'Any other deck'], icons });
}

export function marketsOf(markets: readonly Market[], kind: MarketKind): Market[] {
  return markets.filter(m => m.kind === kind);
}

/** The latest round's match markets. */
export function latestMatches(markets: readonly Market[]): Market[] {
  const matches = marketsOf(markets, 'match');
  const latest = Math.max(0, ...matches.map(m => m.round ?? 0));
  return matches.filter(m => m.round === latest);
}

export const aboutOf = (market: Market): About => ({
  kind: market.kind,
  names: market.names,
  round: market.round,
  table: market.table,
  stage: market.stage
});

// ---------------------------------------------------------------- the gate

export interface Gate {
  open: boolean;
  /** Why it's shut, and when it opens, for the closed state. */
  note: string;
}

const OPEN: Gate = { open: true, note: '' };
export const CLOSED: Gate = { open: false, note: 'Picks are closed' };

function earlyGate(event: EventState): Gate {
  return swissPlayed(event) < EARLY_CLOSE_ROUND
    ? OPEN
    : { open: false, note: `Closed after round ${EARLY_CLOSE_ROUND}` };
}

/** Top 8 picks stay open between rounds until the cut; day 2 picks close when day 2 begins. */
function playerGate(event: EventState, now: number, kind: MarketKind): Gate {
  if (inCut(event)) {
    return { open: false, note: 'Closed when the top cut began' };
  }
  if (kind === 'day2' && event.round > structureOf(event).day1) {
    return { open: false, note: 'Closed when day 2 began' };
  }
  const phase = phaseAt(event, now);
  if (phase === 'playing' || phase === 'paired') {
    return { open: false, note: `Reopens when round ${event.round} finishes` };
  }
  return OPEN;
}

function matchGate(event: EventState, now: number, market: Market): Gate {
  const live = phaseAt(event, now) === 'paired' && event.round === market.round;
  return live ? OPEN : { open: false, note: 'Closed when the round started' };
}

/** Whether a market takes picks at `now`. */
export function gate(event: EventState, market: Market, now: number): Gate {
  if (market.status !== 'open' || event.finished) {
    return { open: false, note: 'Settled' };
  }
  if (market.kind === 'match') {
    return matchGate(event, now, market);
  }
  return market.kind === 'deck' ? earlyGate(event) : playerGate(event, now, market.kind);
}

/** Card picks are open until round 1 starts, so nothing seen in play reaches their fixed odds. */
export function cardGate(event: EventState, now: number): Gate {
  if (event.finished) {
    return { open: false, note: 'Settled' };
  }
  const phase = phaseAt(event, now);
  const before = phase === 'pre' || (phase === 'paired' && event.round === 1);
  return before ? OPEN : { open: false, note: 'Closed when round 1 started' };
}

// ---------------------------------------------------------------- trading

export type PickRefusal = 'closed' | 'funds' | 'moved' | 'stake' | 'unsaved';

export type Quoted = { ok: true; filled: Quote; next: Market } | { ok: false; reason: PickRefusal };

/**
 * Prices a pick at the quote the player saw: the market must still take picks
 * and be at the quoted version, and the wallet must cover the charge. `next`
 * is the market after the pick, which only a signed-in pick moves.
 */
export function quotePick(
  at: { event: EventState; now: number },
  market: Market | undefined,
  order: { outcome: number; stake: number; version: number },
  balance: number
): Quoted {
  if (!market || !gate(at.event, market, at.now).open || !(order.outcome in market.q)) {
    return { ok: false, reason: 'closed' };
  }
  if (market.version !== order.version) {
    return { ok: false, reason: 'moved' };
  }
  // Whole points only, as a card pick takes them.
  const filled = Number.isInteger(order.stake) ? quote(market.q, market.b, order.outcome, order.stake) : null;
  if (!filled) {
    return { ok: false, reason: 'stake' };
  }
  if (filled.charge > balance) {
    return { ok: false, reason: 'funds' };
  }
  return { ok: true, filled, next: { ...market, q: fill(market.q, filled), version: market.version + 1 } };
}

/** Points riding on picks that haven't settled. */
export function riding(wallet: Wallet): number {
  const market = wallet.picks.reduce((sum, p) => (p.result ? sum : sum + p.charge), 0);
  return wallet.cardPicks.reduce((sum, p) => (p.result ? sum : sum + p.stake), market);
}

// ---------------------------------------------------------------- card picks

export interface CardSizes {
  cut: number;
  day2: number;
}

/** Day 2 before the field is known, by the kind of event: an estimate from this season's majors. */
const DAY2_BY_KIND: Record<EventState['kind'], number> = { regional: 450, international: 550, worlds: 200 };
/** Every major this season has cut to 16. */
const CUT_SEATS = 16;

/** Decks a card pick is counted over: the top cut, and about 18% of the field for day 2. */
export function cardSizes(event: EventState): CardSizes {
  const day2 = event.field > 0 ? Math.round(event.field * DAY2_SHARE) : DAY2_BY_KIND[event.kind];
  return { cut: event.cut?.size ?? CUT_SEATS, day2 };
}

/** The least an open card pick pays if it hits: one deck, no placement bonus, the parlay if taken. */
export function cardLeast(pick: Pick | CardPick): number {
  if (!('odds' in pick)) {
    return pick.payout;
  }
  return Math.floor(pick.stake * Math.min(MULTIPLIER_CAP, pick.odds.hit * (pick.exact?.x ?? 1)));
}

/** How much more a card takes at this event: for a safe pick, the event's safe limit less what's on every safe pick. */
export function cardRoom(wallet: Wallet, slug: string, safe: boolean): number {
  if (!safe) {
    return Infinity;
  }
  const on = wallet.cardPicks.filter(p => p.slug === slug && p.safe && !p.result).reduce((sum, p) => sum + p.stake, 0);
  return Math.max(0, SAFE_STAKE - on);
}

export type CardQuoted =
  { ok: true; pick: Omit<CardPick, 'id'> } | { ok: false; reason: Exclude<PickRefusal, 'moved'> };

/** A card pick at the house's posted odds. The stake leaves the wallet now; the payout comes when the lists post. */
export function quoteCard(
  at: { event: EventState; now: number },
  card: CardInfo | undefined,
  order: { stake: number; exact?: number },
  wallet: Wallet
): CardQuoted {
  const { event, now } = at;
  if (!card || !cardGate(event, now).open) {
    return { ok: false, reason: 'closed' };
  }
  if (!(order.stake >= 1) || !Number.isInteger(order.stake)) {
    return { ok: false, reason: 'stake' };
  }
  if (order.stake > wallet.balance) {
    return { ok: false, reason: 'funds' };
  }
  const sizes = cardSizes(event);
  const safe = isSafe(card, sizes);
  const tier = tierOf(card);
  const copies = tier === 'cut' ? order.exact : undefined;
  const pick: Omit<CardPick, 'id'> = {
    slug: event.slug,
    card: card.uid,
    name: card.name,
    tier,
    stake: order.stake,
    odds: cardOdds(card, sizes),
    exact: copies === undefined ? undefined : { copies, x: exactMultiplier(card, copies) },
    safe,
    at: now
  };
  // Payouts round down, so a small stake on a short multiplier can't gain on a hit.
  if (order.stake > cardRoom(wallet, event.slug, safe) || cardLeast(pick as CardPick) <= order.stake) {
    return { ok: false, reason: 'stake' };
  }
  return { ok: true, pick };
}

// ---------------------------------------------------------------- the house offer

/** The house offer shows when you're nearly out, haven't taken it at this event, and deck picks are still open. */
export function houseOffered(wallet: Wallet, event: EventState | null, deck: Market | undefined, now: number): boolean {
  return (
    event !== null &&
    deck !== undefined &&
    !wallet.house.some(h => h.slug === event.slug) &&
    wallet.balance + riding(wallet) <= HOUSE_AT_MOST &&
    gate(event, deck, now).open
  );
}

// ---------------------------------------------------------------- settlement

/** A market pick once its market has settled or been voided; unchanged while it's open. */
export function settlePick(pick: Pick, market: Market | undefined): Pick {
  if (pick.result || !market || market.status === 'open') {
    return pick;
  }
  const late = market.voidAfter !== undefined && pick.at >= market.voidAfter;
  if (market.status === 'void' || late) {
    return { ...pick, result: 'refunded' };
  }
  return { ...pick, result: pick.outcome === market.result ? 'won' : 'lost' };
}

/** What a settled market pick paid back: the payout if it won, the charge if refunded. */
export function pickPaid(pick: Pick): number {
  if (pick.result === 'won') {
    return pick.payout;
  }
  return pick.result === 'refunded' ? pick.charge : 0;
}

/** A card pick once the lists are in. */
export function settleCard(pick: CardPick, outcome: CardOutcome): CardPick {
  const paid = Math.floor(pick.stake * paysFrom(pick.odds, outcome, pick.exact));
  return { ...pick, result: paid > 0 ? 'won' : 'lost', paid, outcome };
}

/** The house offer pays if a top cut list runs the house card. */
export function settleHouse(house: HousePick, cut: CardOutcome): HousePick {
  return { ...house, result: cut.decks > 0 ? 'won' : 'lost' };
}

/** What happened to a card in each tier's counted decks; a card no list there ran is absent. */
export interface ListOutcomes {
  /** The champion's deck, as the lists label it. */
  winner: string | null;
  cards: Record<string, { cut?: CardOutcome; day2?: CardOutcome }>;
}

const MISSED: Record<CardTier, CardOutcome> = {
  cut: { decks: 0, placement: 'cut', copies: 0 },
  day2: { decks: 0, placement: 'day2', copies: 0 }
};

export const outcomeOf = (lists: ListOutcomes, card: string, tier: CardTier): CardOutcome =>
  lists.cards[card]?.[tier] ?? MISSED[tier];

/**
 * A wallet with every pick its markets or the lists have decided settled, and
 * the balance paid. Local seasons settle this way; the server settles the same
 * picks with the same functions.
 */
export function settleWallet(
  wallet: Wallet,
  markets: ReadonlyMap<string, Market>,
  lists: ReadonlyMap<string, ListOutcomes>
): Wallet {
  let { balance } = wallet;
  const picks = wallet.picks.map(p => {
    const next = settlePick(p, markets.get(`${p.slug}:${p.market}`));
    balance += next === p ? 0 : pickPaid(next);
    return next;
  });
  const cardPicks = wallet.cardPicks.map(p => {
    const listed = lists.get(p.slug);
    if (p.result || !listed) {
      return p;
    }
    const next = settleCard(p, outcomeOf(listed, p.card, p.tier));
    balance += next.paid ?? 0;
    return next;
  });
  const house = wallet.house.map(h => {
    const listed = lists.get(h.slug);
    if (h.result || !listed) {
      return h;
    }
    const next = settleHouse(h, outcomeOf(listed, h.card, 'cut'));
    balance += next.result === 'won' ? HOUSE_STAKE : 0;
    return next;
  });
  return { ...wallet, balance, picks, cardPicks, house };
}

/** Points the season has won or lost on settled picks, the house offer included. */
export function settledNet(wallet: Wallet): number {
  const house = wallet.house.reduce((sum, h) => sum + (h.result === 'won' ? HOUSE_STAKE : 0), 0);
  const cards = wallet.cardPicks.reduce((sum, p) => (p.result ? sum + (p.paid ?? 0) - p.stake : sum), house);
  return wallet.picks.reduce((sum, p) => (p.result ? sum + pickPaid(p) - p.charge : sum), cards);
}
