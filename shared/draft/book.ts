/**
 * Draft's book: markets, the season wallet and every rule a pick follows (when
 * each market takes picks, quotes held to a market version, settlement, the
 * house offer). The server runs it for signed-in seasons and is the only place
 * prices are set; a local season runs the same rules in the browser against
 * the server's published markets, without moving them. All functions are pure.
 *
 * Two kinds of market, priced by the crowd's picks (./lmsr):
 * - day2, t128 and cut: does a featured player make day 2, the top 128 (a
 *   final placing of 128th or better), or the cut of 13. Open before round 1
 *   and between rounds: day 2 until day 2 pairs, the rest until the cut. The
 *   house opens each from the player's record and moves it to a fair price
 *   from the standings in the same change that reopens it (see ./chances).
 *   Every player pick is that they make it, and it pays more the deeper
 *   inside the finish they place (`finishBonus`).
 * - match: who wins a top table. Open for a few minutes after the round pairs.
 *
 * And two kinds of pick at the house's fixed price, from the event's card book:
 * - deck picks: a tracked deck in day 2, the top 128 or the cut. A pick pays
 *   its stake times the deck's share of that finish over the share the book
 *   predicted (`deckPays`), so a deck the field expects half a copy of pays
 *   four times the stake with two copies, and a big deck under its prediction
 *   pays back less than its stake. Open until round 1 pairs.
 * - card picks (./cards): does a card make the top cut, or for rare cards day
 *   2, with bonuses for how many decks run it and how far they go. Open until
 *   round 1 starts. Each keeps the odds it was placed at, or last added to
 *   or changed at, for its whole stake.
 *
 * Events on the same weekend form one board (./board): the deck and card
 * picks and house offer live on its first event, apply to them all and pay
 * the average across them, and close as soon as they would at any of them.
 * @module shared/draft/book
 */

import {
  type CardBook,
  type CardInfo,
  type CardOdds,
  cardOdds,
  type CardOutcome,
  type CardTier,
  DAY2_SHARE,
  type DeckColumns,
  exactMultiplier,
  isSafe,
  mostFrom,
  MULTIPLIER_CAP,
  paysFrom,
  tierOf
} from './cards';
import type { Chances, Season } from './chances';
import { carries, type EventState, inCut, LIST_TIERS, type ListTier, phaseAt, structureOf } from './event';
import { cost, fill, prices, quote, type Quote, seed, SHARE_PAYOUT } from './lmsr';

export const START_BALANCE = 1000;
export const HOUSE_STAKE = 200;
export const HOUSE_AT_MOST = 200;
export const MATCH_TABLES = 4;
/** The house offer's card. */
export const HOUSE_CARD = "Boss's Orders";
/** How far one account's picks may move an outcome's chance in total, between the house's prices. */
export const MOVE_CAP = 0.1;

const PLAYER_DEPTH = { b: 15, floor: 0.03 };

/** Players in the cut every deck pick counts: 3 byes, then 4 to 8 play 9 to 13. */
export const CUT_OF = 13;
export const TOP_128 = 128;

/**
 * A player pick that comes in pays the Yes payout it bought, at the price when
 * picked, times `finishBonus(place, line)` over the `par` it locked:
 *
 *   paid = floor(payout × finishBonus(place, line) / par)
 *   finishBonus(place, line) = 1 + (line − place) / (line − 1)
 *
 * The bonus runs from 1 for the last place inside the finish's line (day 2's
 * size, 128, or the cut's players) to 2 for 1st, so 1st on a top 128 pick pays
 * about twice what 127th does. `par` is what the bonus is worth on average if
 * the player makes it, under the house model (`parOf`), which prices the bonus
 * into the odds: a pick at the house's price returns its stake on average.
 * For example, a 50-point top 128 pick at 25 buys 200 points of payout. With a
 * par of 1.45 it pays floor(200 / 1.45) = 137 at 128th, floor(200 × 1.457 / 1.45)
 * = 200 at 70th, and floor(200 × 2 / 1.45) = 275 at 1st.
 */
export function finishBonus(place: number, line: number): number {
  return line > 1 ? 1 + (line - Math.min(Math.max(place, 1), line)) / (line - 1) : 1;
}

/** Each finish's line: the cut of 13, the top 128, and day 2 at `day2` players. */
const lines = (day2: number) => [CUT_OF, Math.min(TOP_128, day2), day2];
const DEPTH: Record<ListTier, number> = { cut: 1, t128: 2, day2: 3 };

/**
 * A player's par in a finish: the bonus their average place inside it earns,
 * from their chances of reaching each line inside it, each place between two
 * lines as likely as the next. Day 2 is `day2` players.
 */
export function parOf(tier: ListTier, chances: Chances, day2: number): number {
  const ends = lines(day2).slice(0, DEPTH[tier]);
  const reach = [chances.cut, chances.t128, chances.day2].slice(0, DEPTH[tier]);
  // Each line holds at most the chance of the one outside it.
  for (let i = reach.length - 2; i >= 0; i -= 1) {
    reach[i] = Math.min(reach[i], reach[i + 1]);
  }
  const made = reach.at(-1) ?? 0;
  const line = ends.at(-1) ?? 1;
  const place = reach.reduce(
    (sum, p, i) => sum + ((p - (reach[i - 1] ?? 0)) * ((ends[i - 1] ?? 0) + 1 + ends[i])) / 2,
    0
  );
  return finishBonus(made > 0 ? place / made : (line + 1) / 2, line);
}

/** What a market pick pays if it comes in, at a finish `bonus` (1 at the line, 2 for 1st). */
export const paysAt = (pick: { payout: number; par?: number }, bonus = 1): number =>
  Math.floor((pick.payout * bonus) / (pick.par ?? 1) + 1e-9);

/** Each kind's depth `b` and opening floor. */
export const LIQUIDITY: Record<MarketKind, { b: number; floor: number }> = {
  day2: PLAYER_DEPTH,
  t128: PLAYER_DEPTH,
  cut: PLAYER_DEPTH,
  match: { b: 15, floor: 0.1 }
};

/** A featured player making day 2, the top 128 or the cut; or a top table. */
export type MarketKind = ListTier | 'match';

/** Whether a market is one of a featured player's. */
export const isPlayerMarket = (market: { kind: MarketKind }): boolean => market.kind !== 'match';

export interface Market {
  id: string;
  kind: MarketKind;
  /** A player's market: the player. Match: both seats, outcome 0 first. */
  names: string[];
  /** Each seat's key (shared/live/view `seatKey`) and record, W-L-T. */
  keys?: string[];
  records?: string[];
  /** Match markets: the round, the table, and the top cut round's name (`Top 8`, `Final`) in the cut. */
  round?: number;
  table?: number;
  stage?: string;
  /** A player's market: the record the house prices it from, and the finish bonus it's worth on average (`parOf`). */
  season?: Season;
  par?: number;
  /** A player's market: in the finish, waiting for the final standings to place them; it takes no picks. */
  made?: true;
  /** Settled in: where the player placed and the finish's line (`finishBonus`). */
  place?: number;
  line?: number;
  /** When the house last set the price (ms); picks since then count toward each account's `MOVE_CAP`. */
  pricedAt?: number;
  b: number;
  q: number[];
  /** Shares at opening, for the change since opening. */
  q0: number[];
  version: number;
  status: 'open' | 'settled' | 'void';
  result?: number;
  /** Match markets: picks placed from this time (ms) are refunded, since the table's result may have been out. */
  voidAfter?: number;
  /**
   * In a browser, a player's market nobody has opened yet, quoted from the
   * field (sync `fieldMarkets`) and opened by its first pick; `stale` while
   * the field was priced before the latest results, when it takes no picks.
   */
  unopened?: 'current' | 'stale';
  /** Opened with no pick (/api/draft/open), counting against the event's `MOST_OPENED` until a server pick lands on it. */
  unpicked?: true;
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
  /** How far the pick moved its outcome's chance. */
  move?: number;
  /** A player pick: its market's `par` when picked, which its finish bonus is paid over (`paysAt`). */
  par?: number;
  at: number;
  result?: 'won' | 'lost' | 'refunded';
  /** What a won pick paid, with any finish bonus. */
  paid?: number;
  /** On a weekend board, its events' names (`boardNames`). */
  board?: string[];
}

/** A deck pick: the deck makes a finish, paid by its share there against the share predicted. */
export interface DeckPick {
  id: number;
  slug: string;
  deck: string;
  tier: ListTier;
  stake: number;
  /** The deck's predicted share of the finish when picked (`DeckInfo` `tiers`). */
  predicted: number;
  /** The copies that share comes to at each board event, the first event's first (`predictedCopies`), for what a copy pays. */
  copies: number[];
  at: number;
  /** Refunded when the tier's lists are final without enough of them to count it (`settleDeck`). */
  result?: 'won' | 'lost' | 'refunded';
  paid?: number;
  /** Once settled, the deck's share of the finish at each board event, and its lists there, the first event's first. */
  shares?: number[];
  made?: number[];
  /** On a board, its events' names, the first event's first (`boardNames`). */
  board?: string[];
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
  /** A safe pick: a card all but sure to make the cut, at a small flat profit. */
  safe: boolean;
  at: number;
  /** Refunded when its tier's lists are final without deciding it (`settleListed`). */
  result?: 'won' | 'lost' | 'refunded';
  /** What it paid, once settled. */
  paid?: number;
  /** What happened, once settled: decks running it, the best finish, copies in that deck. */
  outcome?: CardOutcome;
  /** On a board, what happened at each of its events, the first event's first (`outcome`). */
  outcomes?: CardOutcome[];
  /** On a board, its events' names, the first event's first (`boardNames`). */
  board?: string[];
}

/** The house offer taken at an event. */
export interface HousePick {
  slug: string;
  /** The house card's set and number at that event. */
  card: string;
  /** Refunded, which pays nothing, when the top cut lists are final without deciding it. */
  result?: 'won' | 'lost' | 'refunded';
}

/** A season's wallet: the balance and every pick, across its events. */
export interface Wallet {
  season: string;
  balance: number;
  picks: Pick[];
  deckPicks: DeckPick[];
  cardPicks: CardPick[];
  house: HousePick[];
}

export const newWallet = (season: string): Wallet => ({
  season,
  balance: START_BALANCE,
  picks: [],
  deckPicks: [],
  cardPicks: [],
  house: []
});

export function openMarket(kind: MarketKind, id: string, chances: number[], extra: Partial<Market> = {}): Market {
  const { b, floor } = LIQUIDITY[kind];
  const q = seed(chances, b, floor);
  return { id, kind, names: [], b, q, q0: q, version: 0, status: 'open', ...extra };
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

/**
 * On a weekend board, its events' names, the event's own first, kept with a
 * pick there so it reads the same once the board moves on. Empty off a board.
 */
export const boardNames = (event: EventState): { board?: string[] } =>
  event.board ? { board: [event.name, ...event.board.filter(name => name !== event.name)] } : {};

// ---------------------------------------------------------------- the gate

export interface Gate {
  open: boolean;
  /** Why it's shut, and when it opens, for the closed state. */
  note: string;
}

const OPEN: Gate = { open: true, note: '' };
export const CLOSED: Gate = { open: false, note: 'Picks are closed' };
const SETTLED: Gate = { open: false, note: 'Settled' };
const WAITING: Gate = { open: false, note: 'Waiting for the lists' };
const REPRICING: Gate = { open: false, note: 'Reopens when the new prices are in' };

/** Top 128 and cut picks stay open between rounds until the cut; day 2 picks close when day 2 begins. */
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

/** Whether a market takes picks at `now`. Every market is decided or refunded when the final ends. */
export function gate(event: EventState, market: Market, now: number): Gate {
  if (market.status !== 'open' || market.made || event.finished) {
    return SETTLED;
  }
  const shut = market.kind === 'match' ? matchGate(event, now, market) : playerGate(event, now, market.kind);
  // A quote from a field priced before the latest results waits for the new one, once nothing else holds it shut.
  return shut.open && market.unopened === 'stale' ? REPRICING : shut;
}

/** Waiting on the lists once the final is over, until every tier has settled. */
const listsGate = (event: EventState): Gate => (event.listed.length < LIST_TIERS.length ? WAITING : SETTLED);

/** Deck picks are open until round 1 pairs at any of the board's events, its first event's first. */
export function deckGate(events: readonly EventState[]): Gate {
  if (events.every(event => event.round === 0)) {
    return events.length > 0 ? OPEN : CLOSED;
  }
  return events[0].finished ? listsGate(events[0]) : { open: false, note: 'Closed when round 1 paired' };
}

/** Card picks are open until round 1 starts, so nothing seen in play reaches their fixed odds. */
export function cardGate(event: EventState, now: number): Gate {
  if (event.finished) {
    return listsGate(event);
  }
  const phase = phaseAt(event, now);
  const before = phase === 'pre' || (phase === 'paired' && event.round === 1);
  return before ? OPEN : { open: false, note: 'Closed when round 1 started' };
}

/** A board's card picks close as soon as round 1 starts at any of its events. */
export function boardCardGate(events: readonly EventState[], now: number): Gate {
  return events.map(event => cardGate(event, now)).find(g => !g.open) ?? OPEN;
}

// ---------------------------------------------------------------- trading

export type PickRefusal = 'closed' | 'funds' | 'moved' | 'stake' | 'unsaved';

export type Quoted =
  { ok: true; filled: Quote & { move: number; par?: number }; next: Market } | { ok: false; reason: PickRefusal };

/**
 * The most an account can stake on an outcome now: its picks on the event's
 * market since the house last priced it move the chance at most `MOVE_CAP` in
 * all, so no one account can push a price for another to take. A local season
 * passes no `picks`: its picks move no price, so nothing limits them.
 */
export function moveRoom(market: Market, outcome: number, picks: readonly Pick[] | null, slug: string): number {
  if (!picks) {
    return Infinity;
  }
  const moved = picks
    .filter(p => p.slug === slug && p.market === market.id && p.outcome === outcome && p.at >= (market.pricedAt ?? 0))
    .reduce((sum, p) => sum + (p.move ?? 0), 0);
  const from = prices(market.q, market.b)[outcome] ?? 0;
  const to = Math.max(from, from + MOVE_CAP - moved);
  // Buying an outcome from chance p to p' costs 100 · b · ln((1 − p) / (1 − p')).
  return to >= 1 ? Infinity : Math.floor(SHARE_PAYOUT * market.b * Math.log((1 - from) / (1 - to)));
}

/**
 * A local season's market: the house price moved by the player's own picks
 * on it since the house last priced it, so ten small picks cost what one of
 * their total would. Only the quote moves; the version stays the house's.
 */
export function withFills(market: Market, picks: readonly Pick[], slug: string): Market {
  const since = market.pricedAt ?? 0;
  const mine = picks.filter(p => p.slug === slug && p.market === market.id && p.at >= since);
  return mine.length ? { ...market, q: mine.reduce<number[]>((q, p) => fill(q, p), [...market.q]) } : market;
}

/** Whether a market takes a pick on this outcome: a player pick is always that they make it. */
const takesSide = (market: Market, outcome: number): boolean =>
  isPlayerMarket(market) ? outcome === 0 : outcome in market.q;

/** A player's market's par, which a pick on it locks (`paysAt`). */
const parOn = (market: Market): { par?: number } => (market.par ? { par: market.par } : {});

/**
 * Prices a pick at the quote the player saw: the market must still take picks
 * and be at the quoted version, the stake must fit the account's `moveRoom`,
 * and the wallet must cover the charge. `next` is the market after the pick,
 * which only a signed-in pick moves.
 */
export function quotePick(
  at: { event: EventState; now: number },
  market: Market | undefined,
  order: { outcome: number; stake: number; version: number },
  wallet: { balance: number; picks: readonly Pick[] | null }
): Quoted {
  if (!market || !takesSide(market, order.outcome) || !gate(at.event, market, at.now).open) {
    return { ok: false, reason: 'closed' };
  }
  if (market.version !== order.version) {
    return { ok: false, reason: 'moved' };
  }
  // Whole points only, as a card pick takes them.
  const room = moveRoom(market, order.outcome, wallet.picks, at.event.slug);
  const filled =
    Number.isInteger(order.stake) && order.stake <= room ? quote(market.q, market.b, order.outcome, order.stake) : null;
  if (!filled) {
    return { ok: false, reason: 'stake' };
  }
  if (filled.charge > wallet.balance) {
    return { ok: false, reason: 'funds' };
  }
  const q = fill(market.q, filled);
  const move = prices(q, market.b)[order.outcome] - prices(market.q, market.b)[order.outcome];
  return {
    ok: true,
    filled: { ...filled, move, ...parOn(market) },
    next: { ...market, q, version: market.version + 1 }
  };
}

/** Points riding on picks that haven't settled. */
export function riding(wallet: Wallet): number {
  const market = wallet.picks.reduce((sum, p) => (p.result ? sum : sum + p.charge), 0);
  const fixed = [...wallet.deckPicks, ...wallet.cardPicks];
  return fixed.reduce((sum, p) => (p.result ? sum : sum + p.stake), market);
}

// ---------------------------------------------------------------- deck picks

/** A tracked deck in the card book, with its predicted share of the field and of each finish. */
export interface DeckInfo {
  label: string;
  icons: string[];
  share: number;
  tiers: Record<ListTier, number>;
  /** Found by search alone (book `unlisted`). */
  unlisted?: boolean;
}

function deckRows(decks: DeckColumns, unlisted?: boolean): DeckInfo[] {
  const { tiers } = decks;
  if (!tiers) {
    return [];
  }
  return decks.decks.map((label, i) => ({
    label,
    icons: decks.icons?.[i] ?? [],
    share: decks.shares[i] ?? 0,
    tiers: { day2: tiers.day2[i] ?? 0, t128: tiers.t128[i] ?? 0, cut: tiers.cut[i] ?? 0 },
    ...(unlisted ? { unlisted } : {})
  }));
}

/** The book's tracked decks, then the ones found by search alone; a book without tier predictions offers none. */
export function deckList(book: CardBook): DeckInfo[] {
  return book.tiers ? [...deckRows(book), ...(book.unlisted ? deckRows(book.unlisted, true) : [])] : [];
}

/** The players in a finish, as a deck pick counts copies: day 2 as `cardSizes` expects it. */
export function tierSize(event: EventState, tier: ListTier): number {
  return tier === 'day2' ? cardSizes(event).day2 : tier === 't128' ? TOP_128 : CUT_OF;
}

/**
 * Whether a deck pick on the finish is offered at every event on the board.
 * The top 128 is only when day 2 is expected to hold at least 128, since the
 * lists cover day 2 alone; one that can't be counted after all is refunded.
 */
export const tierOffered = (events: readonly EventState[], tier: ListTier): boolean =>
  tier !== 't128' || events.every(event => tierSize(event, 'day2') >= TOP_128);

/** Copies the book predicts in the finish at each of the board's events. */
export const predictedCopies = (events: readonly EventState[], tier: ListTier, predicted: number): number[] =>
  events.map(event => predicted * tierSize(event, tier));

/**
 * About what a deck pick pays for each copy in its finish at each board event:
 * a copy adds one list's share at its event, and the board pays the average.
 * Only an estimate, since it settles on the lists each finish actually has.
 */
export const perCopy = (pick: { stake: number; copies: readonly number[] }): number[] =>
  pick.copies.map(copies => pick.stake / (copies * pick.copies.length));

/** What a deck pick pays: the stake times the deck's share of the finish, averaged over the board, over the share predicted. */
export function deckPays(stake: number, predicted: number, shares: readonly number[]): number {
  const share = shares.reduce((sum, s) => sum + s, 0) / shares.length;
  // A hair over, so a ratio that is a whole number in theory isn't floored below it.
  return Math.floor((stake * share) / predicted + 1e-9);
}

export type DeckQuoted =
  { ok: true; pick: Omit<DeckPick, 'id'> } | { ok: false; reason: Exclude<PickRefusal, 'moved'> };

/** A deck pick at the book's predicted share; the stake leaves the wallet now. `board` holds its followed events. */
export function quoteDeck(
  at: { event: EventState; now: number; board?: readonly EventState[] },
  deck: DeckInfo | undefined,
  order: { tier: ListTier; stake: number },
  wallet: { balance: number }
): DeckQuoted {
  const board = at.board ?? [at.event];
  const predicted = deck?.tiers[order.tier] ?? 0;
  if (!deck || !deckGate(board).open || !tierOffered(board, order.tier) || !(predicted > 0)) {
    return { ok: false, reason: 'closed' };
  }
  if (!(order.stake >= 1) || !Number.isInteger(order.stake)) {
    return { ok: false, reason: 'stake' };
  }
  if (order.stake > wallet.balance) {
    return { ok: false, reason: 'funds' };
  }
  const copies = predictedCopies(board, order.tier, predicted);
  const pick = { slug: at.event.slug, ...boardNames(at.event), deck: deck.label, ...order, predicted, copies };
  return { ok: true, pick: { ...pick, at: at.now } };
}

// ---------------------------------------------------------------- card picks

export interface CardSizes {
  cut: number;
  day2: number;
}

/** Day 2 before the field is known, by the kind of event: an estimate from this season's majors. */
export const DAY2_BY_KIND: Record<EventState['kind'], number> = { regional: 450, international: 550, worlds: 200 };
/** Every major this season has cut to 16. */
const CUT_SEATS = 16;

/** Decks a card pick is counted over: the top cut, and about 18% of the field for day 2. */
export function cardSizes(event: EventState): CardSizes {
  const day2 = event.field > 0 ? Math.round(event.field * DAY2_SHARE) : DAY2_BY_KIND[event.kind];
  return { cut: event.cut?.size ?? CUT_SEATS, day2 };
}

/**
 * What a card quote is priced on: the book's revision and the sizes its odds
 * count over, which round 1's field can change while picks are still open. A
 * signed-in card pick names it, and the server refuses any other.
 */
export function cardRevision(revision: string, event: EventState): string {
  const { cut, day2 } = cardSizes(event);
  return `${revision}:${cut}:${day2}`;
}

/** The least an open card pick pays if it hits: one deck, no placement bonus, the parlay if taken. */
export function cardLeast(pick: Pick | CardPick): number {
  if (!('odds' in pick)) {
    return pick.payout;
  }
  return Math.floor(pick.stake * Math.min(MULTIPLIER_CAP, pick.odds.hit * (pick.exact?.x ?? 1)));
}

/** The most an open card pick pays if it hits: every deck and finish bonus, the parlay if taken. */
export function cardMost(pick: CardPick): number {
  return Math.floor(pick.stake * mostFrom(pick.odds, pick.exact?.x));
}

/**
 * The parlay leg for a top cut pick's count, if one was asked for. Null for a
 * count the slip doesn't offer: any on a day 2 card, and one that multiplies
 * by ×1 or less, as every count of a card lists run once (an ACE SPEC) does,
 * adds no risk to the pick.
 */
function parlayOf(card: CardInfo, tier: CardTier, copies?: number): CardPick['exact'] | null {
  if (copies === undefined) {
    return undefined;
  }
  if (tier !== 'cut') {
    return null;
  }
  const x = exactMultiplier(card, copies);
  return x > 1 ? { copies, x } : null;
}

export type CardQuoted =
  { ok: true; pick: Omit<CardPick, 'id'> } | { ok: false; reason: Exclude<PickRefusal, 'moved'> };

/**
 * A card pick at the house's posted odds. The stake leaves the wallet now; the
 * payout comes when the lists post. On a board, `board` holds its followed
 * events, any of which closes the picks.
 */
export function quoteCard(
  at: { event: EventState; now: number; board?: readonly EventState[] },
  card: CardInfo | undefined,
  order: { stake: number; exact?: number },
  wallet: { balance: number }
): CardQuoted {
  const { event, now } = at;
  if (!card || !boardCardGate(at.board ?? [event], now).open) {
    return { ok: false, reason: 'closed' };
  }
  if (!(order.stake >= 1) || !Number.isInteger(order.stake)) {
    return { ok: false, reason: 'stake' };
  }
  if (order.stake > wallet.balance) {
    return { ok: false, reason: 'funds' };
  }
  const sizes = cardSizes(event);
  const tier = tierOf(card);
  const exact = parlayOf(card, tier, order.exact);
  if (exact === null) {
    return { ok: false, reason: 'stake' };
  }
  // A wrong count loses a parlay, so it's never safe.
  const safe = exact === undefined && isSafe(card, sizes);
  const pick: Omit<CardPick, 'id'> = {
    slug: event.slug,
    ...boardNames(event),
    card: card.uid,
    name: card.name,
    tier,
    stake: order.stake,
    odds: cardOdds(card, sizes),
    exact,
    safe,
    at: now
  };
  // Payouts round down, so a small stake on a short multiplier can't gain on a hit.
  if (cardLeast(pick as CardPick) <= order.stake) {
    return { ok: false, reason: 'stake' };
  }
  return { ok: true, pick };
}

// ---------------------------------------------------------------- changing a pick

/*
 * A season holds at most one open pick on an outcome: a new pick on it merges
 * into the open one, and the open one can be changed or cancelled while its
 * kind still takes picks. An order's `total` makes its stake the pick's new
 * total rather than an addition, and a total of 0 cancels the pick. Every
 * change prices the whole pick as it stands now, as cancelling and picking
 * again would.
 */

/** A change: the stake, added to the open pick's or, with `total`, its new total. */
export interface Restake {
  stake: number;
  total?: boolean;
}

const openOf = <P extends { slug: string; result?: string }>(
  picks: readonly P[],
  slug: string,
  same: (p: P) => boolean
) => picks.find(p => !p.result && p.slug === slug && same(p));

/**
 * The open pick on an outcome, which a new one there merges into. A market
 * pick's is one placed since the house last priced its market, as shares
 * from before then no longer move its price; a match market's picks never
 * merge, since a pick after its result first showed is refunded on its own.
 */
export const mergesSince = (market: Market): number =>
  market.kind === 'match' ? Number.MAX_SAFE_INTEGER : (market.pricedAt ?? 0);
export const openMarketPick = (wallet: Wallet, slug: string, market: Market, outcome: number) =>
  openOf(wallet.picks, slug, p => p.market === market.id && p.outcome === outcome && p.at >= mergesSince(market));
export const openDeckPick = (wallet: Wallet, slug: string, deck: string, tier: ListTier) =>
  openOf(wallet.deckPicks, slug, p => p.deck === deck && p.tier === tier);
export const openCardPick = (wallet: Wallet, slug: string, card: string, exact?: number) =>
  openOf(wallet.cardPicks, slug, p => p.card === card && p.exact?.copies === exact);

/**
 * What an open market pick sells back for at the market as it stands, and the
 * market's shares after: what it cost if nobody has picked the market since,
 * less if its price has fallen, and never more, so cancelling is no way to trade.
 */
export function sellBack(market: Market, pick: Pick): { refund: number; q: number[] } {
  const q = market.q.map((x, i) => (i === pick.outcome ? x - pick.shares : x));
  const value = Math.ceil(cost(market.q, market.b) - cost(q, market.b) - 1e-9);
  return { refund: Math.min(pick.charge, Math.max(0, value)), q };
}

type Filled = Quote & { move: number; par?: number };

/** A fill added to the open pick on its outcome, placed since the house last priced the market (`openMarketPick`). */
function mergeFill(open: Pick, filled: Filled): Filled {
  const shares = Math.round((open.shares + filled.shares) * 100) / 100;
  const charge = open.charge + filled.charge;
  const move = (open.move ?? 0) + filled.move;
  const average = Math.ceil((charge / shares) * 10) / 10;
  return { ...filled, shares, charge, payout: open.payout + filled.payout, average, move };
}

/**
 * A market pick's change: the pick after it (null once cancelled), the market
 * after it, and the points it takes from the wallet (`delta`, negative for
 * what it gives back). A total sells the open pick back first (`sellBack`).
 */
export type MarketChanged =
  { ok: true; filled: Filled | null; next: Market; delta: number } | { ok: false; reason: PickRefusal };

function cancelMarket(
  at: { event: EventState; now: number },
  market: Market | undefined,
  version: number,
  open: Pick | undefined
): MarketChanged {
  if (!market || !open || !gate(at.event, market, at.now).open) {
    return { ok: false, reason: 'closed' };
  }
  if (market.version !== version) {
    return { ok: false, reason: 'moved' };
  }
  const { refund, q } = sellBack(market, open);
  return { ok: true, filled: null, next: { ...market, q, version: market.version + 1 }, delta: -refund };
}

/** The wallet a change is quoted from, and the open pick on the outcome it merges into or changes. */
interface Holding<P> {
  balance: number;
  open?: P;
}

/** A market change's wallet: as `quotePick` takes it, with the open pick. */
type MarketHolding = Holding<Pick> & { picks: readonly Pick[] | null };

/** With a `total`, the market and the account's picks once the open pick is sold back, and what that gave back. */
function sellingFirst(market: Market, order: Restake, wallet: MarketHolding) {
  const { open } = wallet;
  if (!order.total || !open) {
    return { market, picks: wallet.picks, refund: 0 };
  }
  const { refund, q } = sellBack(market, open);
  // A sold pick no longer moves the price, so it leaves the account's room.
  return { market: { ...market, q }, picks: wallet.picks?.filter(p => p !== open) ?? null, refund };
}

/** A market pick, merged into the open pick on its outcome, or changing it with a `total`. */
export function changeMarketPick(
  at: { event: EventState; now: number },
  market: Market | undefined,
  order: { outcome: number; version: number } & Restake,
  wallet: MarketHolding
): MarketChanged {
  if (order.total && order.stake === 0) {
    return cancelMarket(at, market, order.version, wallet.open);
  }
  // A total changes a pick, so it needs one to change.
  if (!market || (order.total && !wallet.open)) {
    return { ok: false, reason: 'closed' };
  }
  const sale = sellingFirst(market, order, wallet);
  const quoted = quotePick(at, sale.market, order, { balance: wallet.balance + sale.refund, picks: sale.picks });
  if (!quoted.ok) {
    return quoted;
  }
  const { open } = wallet;
  const filled = open && !order.total ? mergeFill(open, quoted.filled) : quoted.filled;
  return { ok: true, filled, next: quoted.next, delta: quoted.filled.charge - sale.refund };
}

/** A deck or card pick's change: the pick after it (null once cancelled), and the points it takes from the wallet. */
export type FixedChanged<P> =
  { ok: true; pick: Omit<P, 'id'> | null; delta: number } | { ok: false; reason: Exclude<PickRefusal, 'moved'> };

/** A fixed pick's whole stake after a change, and the wallet it's quoted from, the open pick's stake back in it. */
function restaked(order: Restake, open: { stake: number } | undefined, balance: number) {
  const back = open?.stake ?? 0;
  return { stake: order.total ? order.stake : order.stake + back, balance: balance + back, back };
}

/** Why a fixed change can't be made as asked: a total with no pick to change, or a stake that isn't whole points. */
function refusedChange(order: Restake, open: unknown): FixedChanged<never> | null {
  if (order.total && !open) {
    return { ok: false, reason: 'closed' };
  }
  const least = order.total ? 0 : 1;
  return Number.isInteger(order.stake) && order.stake >= least ? null : { ok: false, reason: 'stake' };
}

/** A deck pick, merged into the open pick on its deck and finish, or changing it with a `total`. */
export function changeDeckPick(
  at: { event: EventState; now: number; board?: readonly EventState[] },
  deck: DeckInfo | undefined,
  order: { tier: ListTier } & Restake,
  { balance: had, open }: Holding<DeckPick>
): FixedChanged<DeckPick> {
  const refused = refusedChange(order, open);
  if (refused) {
    return refused;
  }
  const { stake, balance, back } = restaked(order, open, had);
  if (stake === 0 && open) {
    return deckGate(at.board ?? [at.event]).open
      ? { ok: true, pick: null, delta: -back }
      : { ok: false, reason: 'closed' };
  }
  const quoted = quoteDeck(at, deck, { tier: order.tier, stake }, { balance });
  return quoted.ok ? { ok: true, pick: quoted.pick, delta: stake - back } : quoted;
}

/** A card pick, merged into the open pick on its card and count, or changing it with a `total`. */
export function changeCardPick(
  at: { event: EventState; now: number; board?: readonly EventState[] },
  card: CardInfo | undefined,
  order: { exact?: number } & Restake,
  { balance: had, open }: Holding<CardPick>
): FixedChanged<CardPick> {
  const refused = refusedChange(order, open);
  if (refused) {
    return refused;
  }
  const { stake, balance, back } = restaked(order, open, had);
  if (stake === 0 && open) {
    const shut = !boardCardGate(at.board ?? [at.event], at.now).open;
    return shut ? { ok: false, reason: 'closed' } : { ok: true, pick: null, delta: -back };
  }
  const quoted = quoteCard(at, card, { stake, exact: order.exact }, { balance });
  return quoted.ok ? { ok: true, pick: quoted.pick, delta: stake - back } : quoted;
}

// ---------------------------------------------------------------- the house offer

/**
 * The house offer shows at the event carrying the board's picks (event
 * `carries`) when you're nearly out, haven't taken it there, and deck picks
 * are still open at every event on the board (`board`, that event first).
 */
export function houseOffered(wallet: Wallet, board: readonly EventState[]): boolean {
  const event = board[0];
  return (
    event !== undefined &&
    carries(event) &&
    !wallet.house.some(h => h.slug === event.slug) &&
    wallet.balance + riding(wallet) <= HOUSE_AT_MOST &&
    deckGate(board).open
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
  if (market.result !== pick.outcome) {
    return { ...pick, result: 'lost' };
  }
  const placed = pick.par !== undefined && market.place !== undefined;
  return {
    ...pick,
    result: 'won',
    paid: placed ? paysAt(pick, finishBonus(market.place ?? 1, market.line ?? 1)) : pick.payout
  };
}

/** What a settled market pick paid back: what it won, the charge if refunded. */
export function pickPaid(pick: Pick): number {
  if (pick.result === 'won') {
    return pick.paid ?? pick.payout;
  }
  return pick.result === 'refunded' ? pick.charge : 0;
}

/** A card pick once the lists are in: on a board, what it pays at each event, averaged. */
export function settleCard(pick: CardPick, outcomes: readonly CardOutcome[]): CardPick {
  const pays = outcomes.reduce((sum, outcome) => sum + paysFrom(pick.odds, outcome, pick.exact), 0);
  const paid = Math.floor((pick.stake * pays) / outcomes.length);
  const each = outcomes.length > 1 ? { outcomes: [...outcomes] } : {};
  return { ...pick, result: paid > 0 ? 'won' : 'lost', paid, outcome: outcomes[0], ...each };
}

/** The house offer pays if a top cut list runs the house card, at any of a board's events. */
export function settleHouse(house: HousePick, cuts: readonly CardOutcome[]): HousePick {
  return { ...house, result: cuts.some(cut => cut.decks > 0) ? 'won' : 'lost' };
}

/** What the lists show in each finish: what each card did there, and how many lists each deck has there. */
export interface ListOutcomes {
  /** By card; a card no list in the finish ran is absent from it. */
  cards: Record<string, { cut?: CardOutcome; day2?: CardOutcome }>;
  /** Lists by deck, as the lists label it, in each finish. */
  decks: Record<ListTier, Record<string, number>>;
  /** The share of each finish's players with a list; 1 once every one has. */
  coverage: Record<ListTier, number>;
  /** The release has the event as final (labs' `completed` and `decklists`), so its lists are all that will come. */
  final: boolean;
}

/** An event whose lists never posted, once they're final. */
export const NO_LISTS: ListOutcomes = {
  cards: {},
  decks: { day2: {}, t128: {}, cut: {} },
  coverage: { day2: 0, t128: 0, cut: 0 },
  final: true
};

/** Once the release is final, a day 2 miss settles if at least this share of day 2 has a list. */
export const DAY2_COVERAGE = 0.95;

/**
 * Whether the lists in a finish are all that count there: every one is in,
 * or for day 2, nearly every one once final. A card no list ran then missed,
 * and a deck's share there is known.
 */
const missSettles = (lists: ListOutcomes, tier: ListTier) =>
  lists.coverage[tier] >= 1 || (tier === 'day2' && lists.final && lists.coverage.day2 >= DAY2_COVERAGE);

/** Whether a tier waits no longer at this event: its misses settle, or it's final and the rest are refunded. */
export const tierOver = (lists: ListOutcomes, tier: ListTier): boolean => lists.final || missSettles(lists, tier);

const fold = (label: string) => label.trim().toLowerCase();

/** A deck's lists in a finish. */
const deckLists = (lists: ListOutcomes, tier: ListTier, deck: string): number =>
  Object.entries(lists.decks[tier]).reduce((sum, [label, n]) => (fold(label) === fold(deck) ? sum + n : sum), 0);

/** A deck's share of the lists in a finish. */
export function deckShare(lists: ListOutcomes, tier: ListTier, deck: string): number {
  const total = Object.values(lists.decks[tier]).reduce((sum, n) => sum + n, 0);
  return total > 0 ? deckLists(lists, tier, deck) / total : 0;
}

/**
 * A deck pick once every board event's lists count its finish (`missSettles`):
 * paid by the deck's share there (`deckPays`). Refunded when its tier is
 * `listed` (sync `tiersListed`) and one still doesn't; otherwise unchanged.
 */
export function settleDeck(pick: DeckPick, lists: readonly ListOutcomes[], listed: boolean): DeckPick {
  if (lists.every(l => missSettles(l, pick.tier))) {
    const shares = lists.map(l => deckShare(l, pick.tier, pick.deck));
    const made = lists.map(l => deckLists(l, pick.tier, pick.deck));
    const paid = deckPays(pick.stake, pick.predicted, shares);
    return { ...pick, result: paid > 0 ? 'won' : 'lost', paid, shares, made };
  }
  return listed ? { ...pick, result: 'refunded', paid: pick.stake } : pick;
}

const MISSED: Record<CardTier, CardOutcome> = {
  cut: { decks: 0, placement: 'cut', copies: 0 },
  day2: { decks: 0, placement: 'day2', copies: 0 }
};

export const outcomeOf = (lists: ListOutcomes, card: string, tier: CardTier): CardOutcome =>
  lists.cards[card]?.[tier] ?? MISSED[tier];

/** What a card did at each event whose lists are given. */
export const outcomesOf = (lists: readonly ListOutcomes[], card: string, tier: CardTier): CardOutcome[] =>
  lists.map(l => outcomeOf(l, card, tier));

/** A card pick as far as the lists settle it: the card, its tier, the parlay's count, and whether it has bonus legs. */
interface Settles {
  card: string;
  tier: CardTier;
  exact?: { copies: number };
  bonus?: boolean;
}

/** Whether a hit's payout grows with more decks or a better finish. */
const hasBonus = (odds: CardOdds): boolean => odds.decks.length + odds.finish.length > 0;

/**
 * What the card did at one event, or null while lists missing there could
 * change it. A flat hit counts at once, since missing lists can only hide one;
 * a hit with bonus legs waits until no missing list can add decks or a better
 * finish. A parlay's count is the best-placed deck's, which a missing list can
 * replace, so it counts only from the champion's list or a complete top cut.
 */
function decidedAt(lists: ListOutcomes, pick: Settles): CardOutcome | null {
  const outcome = outcomeOf(lists, pick.card, pick.tier);
  const hit = outcome.decks > 0 && (pick.exact === undefined || outcome.placement === 'win');
  return (hit && (!pick.bonus || lists.final)) || missSettles(lists, pick.tier) ? outcome : null;
}

/**
 * A card pick from every board event's lists (`decidedAt`). Settled when
 * every event is decided; refunded when its tier is
 * `listed` (sync `tiersListed`) and one still isn't; otherwise unchanged.
 */
export function settleListed(pick: CardPick, lists: readonly ListOutcomes[], listed: boolean): CardPick {
  const settles = { ...pick, bonus: hasBonus(pick.odds) };
  const outcomes = lists.map(l => decidedAt(l, settles));
  if (outcomes.every((o): o is CardOutcome => o !== null)) {
    return settleCard(pick, outcomes);
  }
  return listed ? { ...pick, result: 'refunded', paid: pick.stake } : pick;
}

/** The house offer: won once any top cut list runs its card, lost once every top cut is listed, refunded if `listed` first. */
export function houseListed(house: HousePick, lists: readonly ListOutcomes[], listed: boolean): HousePick {
  const cuts = outcomesOf(lists, house.card, 'cut');
  if (cuts.some(cut => cut.decks > 0) || lists.every(l => missSettles(l, 'cut'))) {
    return settleHouse(house, cuts);
  }
  return listed ? { ...house, result: 'refunded' } : house;
}

/** The key the server finds an open pick by, `+` marking bonus legs (db `duePicks` builds the same in SQL). */
export const settleKey = (pick: Settles): string =>
  `${pick.tier}:${pick.card}${pick.exact ? `#${pick.exact.copies}` : ''}${pick.bonus ? '+' : ''}`;

/** The cards the lists show in a tier, at any event. */
const shown = (lists: readonly ListOutcomes[], tier: CardTier) =>
  new Set(lists.flatMap(l => Object.keys(l.cards).filter(card => l.cards[card][tier])));

/**
 * The picks the lists already decide in tiers still waiting (`settleKey`, and
 * `house:` and its card for the house offer): a card a list shows, plain and
 * at each count seen, with bonus legs and without, wherever every event is
 * decided for it.
 */
export function hitKeys(lists: readonly ListOutcomes[], waiting: readonly CardTier[]): string[] {
  const cards = waiting.flatMap(tier =>
    [...shown(lists, tier)].flatMap(card => {
      const counts = new Set(lists.flatMap(l => l.cards[card]?.[tier]?.copies ?? []));
      const plain: Settles[] = [{ card, tier }, ...[...counts].map(copies => ({ card, tier, exact: { copies } }))];
      const picks = plain.flatMap(p => [p, { ...p, bonus: true }]);
      return picks.filter(p => lists.every(l => decidedAt(l, p) !== null)).map(settleKey);
    })
  );
  const house = waiting.includes('cut') ? [...shown(lists, 'cut')].map(card => `house:${card}`) : [];
  return [...cards, ...house];
}

/** Every board event's lists and the tiers they settle (EventState `listed`). */
export interface Listed {
  lists: readonly ListOutcomes[];
  tiers: readonly ListTier[];
}

/**
 * A wallet with every pick its markets or the lists have decided settled, and
 * the balance paid. Local seasons settle this way; the server settles the same
 * picks with the same functions. `lists` holds, by the slug the picks carry,
 * every board event's lists once the server has found picks in them to settle.
 */
export function settleWallet(
  wallet: Wallet,
  markets: ReadonlyMap<string, Market>,
  lists: ReadonlyMap<string, Listed>
): Wallet {
  let { balance } = wallet;
  const picks = wallet.picks.map(p => {
    const next = settlePick(p, markets.get(`${p.slug}:${p.market}`));
    balance += next === p ? 0 : pickPaid(next);
    return next;
  });
  const deckPicks = wallet.deckPicks.map(p => {
    const listed = lists.get(p.slug);
    const next = p.result || !listed ? p : settleDeck(p, listed.lists, listed.tiers.includes(p.tier));
    balance += next === p ? 0 : (next.paid ?? 0);
    return next;
  });
  const cardPicks = wallet.cardPicks.map(p => {
    const listed = lists.get(p.slug);
    const next = p.result || !listed ? p : settleListed(p, listed.lists, listed.tiers.includes(p.tier));
    balance += next === p ? 0 : (next.paid ?? 0);
    return next;
  });
  const house = wallet.house.map(h => {
    const listed = lists.get(h.slug);
    const next = h.result || !listed ? h : houseListed(h, listed.lists, listed.tiers.includes('cut'));
    balance += next !== h && next.result === 'won' ? HOUSE_STAKE : 0;
    return next;
  });
  return { ...wallet, balance, picks, deckPicks, cardPicks, house };
}

/** Points the season has won or lost on settled picks, the house offer included. */
export function settledNet(wallet: Wallet): number {
  const house = wallet.house.reduce((sum, h) => sum + (h.result === 'won' ? HOUSE_STAKE : 0), 0);
  const fixed = [...wallet.deckPicks, ...wallet.cardPicks];
  const cards = fixed.reduce((sum, p) => (p.result ? sum + (p.paid ?? 0) - p.stake : sum), house);
  return wallet.picks.reduce((sum, p) => (p.result ? sum + pickPaid(p) - p.charge : sum), cards);
}
