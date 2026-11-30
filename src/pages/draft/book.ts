/**
 * The Draft prototype's book: markets, the wallet and every rule the spec
 * gives the server (when each market takes picks, quotes held to a market
 * version, settlement, the house offer). It runs in the browser against the
 * made-up event, so every rule can be tried without accounts or a database.
 * All functions are pure; the page keeps one Book in a store.
 *
 * Four kinds of market:
 * - deck: which deck wins. Open until round 3's results post; the crowd trades it.
 * - player and day2: does a featured player make the top 8, or day 2. Open
 *   between rounds until day 2's first round pairs. The house opens each from
 *   the player's season record and moves it to a fair price from the standings
 *   before the window reopens (see ./chances).
 * - match: who wins a top table. Open from pairing until the round starts.
 *
 * And card picks, priced by the house from real lists (see ./cards): does a
 * card make the top cut, or for rare cards day 2, with bonuses for how many
 * decks run it and how far they go. Open until round 1 starts.
 * @module src/pages/draft/book
 */

import { fill, quote, seed } from '../../../shared/draft/lmsr';
import {
  CARD_LIST,
  type CardOutcome,
  copiesIn,
  DAY2_SHARE,
  isSafe,
  payoutMultiplier,
  type Placement,
  SAFE_STAKE,
  tierOf
} from './cards';
import { chancesOf, weigh, winChance } from './chances';
import { crowdTrades } from './crowd';
import {
  champion,
  currentRound,
  cutPlayers,
  type EventState,
  inCut,
  newEvent,
  resultsIn,
  roundTables,
  step,
  swissRound
} from './event';
import {
  CUT_SIZE,
  DAY1_ROUNDS,
  DAY2_POINTS,
  day2Field,
  DECK_SHARES,
  makePlayers,
  type Player,
  points,
  records,
  standings
} from './sim';
import { makeSeasons, type Season } from './season';

export const START_BALANCE = 1000;
export const HOUSE_STAKE = 200;
export const HOUSE_AT_MOST = 200;
export const DECK_ID = 'deck';
/** Deck picks close once this round's results post. */
export const EARLY_CLOSE_ROUND = 3;
export const FEATURED_PLAYERS = 24;
const MATCH_TABLES = 4;
/** The house offer's card. */
const HOUSE_CARD = CARD_LIST.findIndex(c => c.name === "Boss's Orders");

const LIQUIDITY: Record<MarketKind, { b: number; floor: number }> = {
  deck: { b: 20, floor: 0.02 },
  player: { b: 5, floor: 0.03 },
  day2: { b: 5, floor: 0.03 },
  match: { b: 5, floor: 0.1 }
};

/** `player` is a featured player making the top 8; `day2` the same player making day 2. */
export type MarketKind = 'deck' | 'player' | 'day2' | 'match';

export interface Market {
  id: string;
  kind: MarketKind;
  /** The player's id or the table number. */
  subject: number;
  /** Match markets: the round and the two seats (outcome 0 is the first). */
  round?: number;
  seats?: [number, number];
  b: number;
  q: number[];
  /** Shares at opening, for the change since opening. */
  q0: number[];
  version: number;
  status: 'open' | 'settled' | 'void';
  result?: number;
}

export interface Pick {
  id: number;
  market: string;
  outcome: number;
  shares: number;
  charge: number;
  payout: number;
  average: number;
  result?: 'won' | 'lost' | 'refunded';
}

/** A house-priced card pick. */
export interface CardPick {
  id: number;
  /** Index into CARD_LIST. */
  card: number;
  stake: number;
  /** The exact-count parlay leg, if taken. */
  exact?: number;
  result?: 'won' | 'lost';
  /** What it paid, once settled. */
  paid?: number;
  /** What happened, once settled: decks running it, the best finish, copies in that deck. */
  outcome?: CardOutcome;
}

export interface Book {
  event: EventState;
  markets: Market[];
  picks: Pick[];
  cardPicks: CardPick[];
  balance: number;
  house: { claimed: boolean; result?: 'won' | 'lost' };
}

function openMarket(kind: MarketKind, id: string, chances: number[], extra: Partial<Market> = {}): Market {
  const { b, floor } = LIQUIDITY[kind];
  const q = seed(chances, b, floor);
  return { id, kind, subject: 0, b, q, q0: q, version: 0, status: 'open', ...extra };
}

const fields = new Map<number, { players: Player[]; seasons: Season[] }>();

function fieldOf(seed: number): { players: Player[]; seasons: Season[] } {
  const known = fields.get(seed);
  if (known) {
    return known;
  }
  const players = makePlayers(seed);
  const made = { players, seasons: makeSeasons(seed, players) };
  // Only the event in play is kept, so a long session of new events doesn't pile up fields.
  fields.clear();
  fields.set(seed, made);
  return made;
}

/** The event's field; built once per seed and kept while that event is in play. */
export function playersOf(book: { event: EventState }): Player[] {
  return fieldOf(book.event.seed).players;
}

/** Each player's season record before this event. */
export function seasonsOf(book: { event: EventState }): Season[] {
  return fieldOf(book.event.seed).seasons;
}

const yesNo = (chance: number) => [chance, 1 - chance];

/** The players whose records give them the best top 8 chances, as the field's known names, each with a top 8 and a day 2 market. */
function featuredMarkets(seasons: readonly Season[]): Market[] {
  const featured = seasons
    .map((season, id) => ({ id, chances: chancesOf(season) }))
    .sort((x, y) => y.chances.top8 - x.chances.top8 || x.id - y.id)
    .slice(0, FEATURED_PLAYERS);
  return [
    ...featured.map(f => openMarket('player', `player-${f.id}`, yesNo(f.chances.top8), { subject: f.id })),
    ...featured.map(f => openMarket('day2', `day2-${f.id}`, yesNo(f.chances.day2), { subject: f.id }))
  ];
}

/** A fresh event. The wallet lasts the season, so a new event carries the balance in. */
export function newBook(seedValue: number, balance = START_BALANCE): Book {
  const event = newEvent(seedValue);
  const deckChances = [...DECK_SHARES, 1 - DECK_SHARES.reduce((sum, share) => sum + share, 0)];
  const markets = [openMarket('deck', DECK_ID, deckChances), ...featuredMarkets(seasonsOf({ event }))];
  return { event, markets, picks: [], cardPicks: [], balance, house: { claimed: false } };
}

export function marketsOf(book: Book, kind: MarketKind): Market[] {
  return book.markets.filter(m => m.kind === kind);
}

export const playerMarkets = (book: Book) => marketsOf(book, 'player');
export const day2Markets = (book: Book) => marketsOf(book, 'day2');

/** The latest round's match markets. */
export function matchMarkets(book: Book): Market[] {
  const matches = marketsOf(book, 'match');
  const latest = Math.max(0, ...matches.map(m => m.round ?? 0));
  return matches.filter(m => m.round === latest);
}

export function marketById(book: Book, id: string): Market | undefined {
  return book.markets.find(m => m.id === id);
}

// ---------------------------------------------------------------- the gate

export interface Gate {
  open: boolean;
  /** Why it's shut, and when it opens, for the closed state. */
  note: string;
}

const OPEN: Gate = { open: true, note: '' };

function earlyGate(event: EventState): Gate {
  return resultsIn(event) < EARLY_CLOSE_ROUND ? OPEN : { open: false, note: `Closed after round ${EARLY_CLOSE_ROUND}` };
}

function playerGate(event: EventState): Gate {
  if (swissRound(event) > DAY1_ROUNDS || inCut(event)) {
    return { open: false, note: 'Closed when day 2 began' };
  }
  if (event.phase === 'playing' || event.phase === 'paired') {
    return { open: false, note: `Reopens when round ${swissRound(event)} finishes` };
  }
  return OPEN;
}

function matchGate(event: EventState, market: Market): Gate {
  const live = event.phase === 'paired' && currentRound(event) === market.round;
  return live ? OPEN : { open: false, note: 'Closed when the round started' };
}

const GATES: Record<MarketKind, (event: EventState, market: Market) => Gate> = {
  deck: earlyGate,
  player: playerGate,
  day2: playerGate,
  match: matchGate
};

/** Whether a market takes picks right now. */
export function gate(book: Book, market: Market): Gate {
  if (market.status !== 'open' || book.event.phase === 'done') {
    return { open: false, note: 'Settled' };
  }
  return GATES[market.kind](book.event, market);
}

// ---------------------------------------------------------------- trading

export type PlaceResult =
  { ok: true; book: Book; pick: Pick } | { ok: false; reason: 'closed' | 'funds' | 'moved' | 'stake' | 'unsaved' };

function updateMarket(markets: readonly Market[], next: Market): Market[] {
  return markets.map(m => (m.id === next.id ? next : m));
}

/**
 * Places a pick at the quote the player saw. Mirrors the server batch: the
 * market must still be open and at the quoted version, and the wallet must
 * cover the charge, or nothing changes.
 */
export function place(
  book: Book,
  order: { market: string; outcome: number; stake: number; version: number; event?: number }
): PlaceResult {
  const market = marketById(book, order.market);
  // Market ids and versions repeat from event to event, so an order names the event it was quoted in.
  const otherEvent = order.event !== undefined && order.event !== book.event.seed;
  if (!market || otherEvent || !gate(book, market).open) {
    return { ok: false, reason: 'closed' };
  }
  if (market.version !== order.version) {
    return { ok: false, reason: 'moved' };
  }
  const filled = quote(market.q, market.b, order.outcome, order.stake);
  if (!filled) {
    return { ok: false, reason: 'stake' };
  }
  if (filled.charge > book.balance) {
    return { ok: false, reason: 'funds' };
  }
  const pick: Pick = { id: book.picks.length + 1, market: market.id, ...filled };
  const next = { ...market, q: fill(market.q, filled), version: market.version + 1 };
  return {
    ok: true,
    pick,
    book: {
      ...book,
      markets: updateMarket(book.markets, next),
      picks: [...book.picks, pick],
      balance: book.balance - filled.charge
    }
  };
}

/** Points riding on picks that haven't settled. */
export function riding(book: Book): number {
  const market = book.picks.reduce((sum, p) => (p.result ? sum : sum + p.charge), 0);
  return book.cardPicks.reduce((sum, p) => (p.result ? sum : sum + p.stake), market);
}

// ---------------------------------------------------------------- card picks

/** Card picks are open until round 1 starts, so nothing seen in play reaches their fixed odds. */
export function cardGate(book: Book): Gate {
  const { event } = book;
  if (event.phase === 'done') {
    return { open: false, note: 'Settled' };
  }
  const before = event.phase === 'pre' || (event.phase === 'paired' && swissRound(event) === 1);
  return before ? OPEN : { open: false, note: 'Closed when round 1 started' };
}

/** Decks a card pick is counted over: the top cut, and about 18% of the field for day 2. */
export function cardSizes(book: Book): { cut: number; day2: number } {
  return { cut: CUT_SIZE, day2: Math.round(playersOf(book).length * DAY2_SHARE) };
}

/** The least an open card pick pays if it hits: one deck, no placement bonus, the parlay if taken. */
export function cardLeast(book: Book, pick: CardPick): number {
  const card = CARD_LIST[pick.card];
  const outcome: CardOutcome = {
    decks: 1,
    placement: tierOf(card) === 'cut' ? 'cut' : 'day2',
    copies: pick.exact ?? 0
  };
  return Math.floor(pick.stake * payoutMultiplier(card, cardSizes(book), outcome, pick.exact));
}

/** How much more a card takes this event: for a safe pick, the event's safe limit less what's on every safe pick; else no limit. */
export function cardRoom(book: Book, card: number): number {
  const sizes = cardSizes(book);
  if (!isSafe(CARD_LIST[card], sizes)) {
    return Infinity;
  }
  const on = book.cardPicks
    .filter(p => !p.result && isSafe(CARD_LIST[p.card], sizes))
    .reduce((sum, p) => sum + p.stake, 0);
  return Math.max(0, SAFE_STAKE - on);
}

export type CardPlaceResult =
  { ok: true; book: Book; pick: CardPick } | { ok: false; reason: 'closed' | 'funds' | 'stake' | 'unsaved' };

/** Places a card pick at the house's posted odds. The stake leaves the wallet now; the payout comes when the lists post. */
export function placeCard(
  book: Book,
  order: { card: number; stake: number; exact?: number; event?: number }
): CardPlaceResult {
  const otherEvent = order.event !== undefined && order.event !== book.event.seed;
  if (otherEvent || !cardGate(book).open || !CARD_LIST[order.card]) {
    return { ok: false, reason: 'closed' };
  }
  if (!(order.stake >= 1) || !Number.isInteger(order.stake)) {
    return { ok: false, reason: 'stake' };
  }
  if (order.stake > book.balance) {
    return { ok: false, reason: 'funds' };
  }
  if (order.stake > cardRoom(book, order.card)) {
    return { ok: false, reason: 'stake' };
  }
  const exact = tierOf(CARD_LIST[order.card]) === 'cut' ? order.exact : undefined;
  const pick: CardPick = { id: book.cardPicks.length + 1, card: order.card, stake: order.stake, exact };
  // Payouts round down, so a small stake on a short multiplier can't gain on a hit.
  if (cardLeast(book, pick) <= order.stake) {
    return { ok: false, reason: 'stake' };
  }
  return {
    ok: true,
    pick,
    book: { ...book, cardPicks: [...book.cardPicks, pick], balance: book.balance - order.stake }
  };
}

/** The house offer shows when you're nearly out and deck picks are still open. */
export function houseOffered(book: Book): boolean {
  const deck = marketById(book, DECK_ID);
  return (
    deck !== undefined && !book.house.claimed && book.balance + riding(book) <= HOUSE_AT_MOST && gate(book, deck).open
  );
}

export function claimHouse(book: Book): Book {
  return houseOffered(book) ? { ...book, house: { claimed: true } } : book;
}

// ---------------------------------------------------------------- settlement

function settleOne(book: Book, id: string, result: number | 'void'): Book {
  const market = marketById(book, id);
  if (!market || market.status !== 'open') {
    return book;
  }
  let { balance } = book;
  const picks = book.picks.map(p => {
    if (p.market !== id || p.result) {
      return p;
    }
    const outcome: Pick['result'] = result === 'void' ? 'refunded' : p.outcome === result ? 'won' : 'lost';
    balance += outcome === 'refunded' ? p.charge : outcome === 'won' ? p.payout : 0;
    const settled: Pick = { ...p, result: outcome };
    return settled;
  });
  const next: Market = result === 'void' ? { ...market, status: 'void' } : { ...market, status: 'settled', result };
  return { ...book, picks, balance, markets: updateMarket(book.markets, next) };
}

function settleMatches(book: Book): Book {
  return matchMarkets(book).reduce((b, m) => {
    const table = roundTables(b.event, m.round ?? 0).find(t => t.table === m.subject);
    if (!table || table.winner === undefined) {
      return b;
    }
    return settleOne(b, m.id, table.winner === null ? 'void' : table.winner === m.seats?.[0] ? 0 : 1);
  }, book);
}

/**
 * A featured player who can no longer reach the day 2 line misses day 2 and
 * the top 8; one already on the line makes day 2. Both settle straight away.
 */
function settleEliminated(book: Book): Book {
  const played = resultsIn(book.event);
  if (played > DAY1_ROUNDS) {
    return book;
  }
  const recs = records(playersOf(book), book.event.swiss);
  const reach = 3 * (DAY1_ROUNDS - played);
  const open = [...playerMarkets(book), ...day2Markets(book)].filter(m => m.status === 'open');
  const out = open.filter(m => points(recs[m.subject]) + reach < DAY2_POINTS);
  const made = open.filter(m => m.kind === 'day2' && points(recs[m.subject]) >= DAY2_POINTS);
  return made.reduce(
    (b, m) => settleOne(b, m.id, 0),
    out.reduce((b, m) => settleOne(b, m.id, 1), book)
  );
}

function settlePlayers(book: Book): Book {
  const cut = new Set(cutPlayers(book.event));
  return playerMarkets(book).reduce((b, m) => settleOne(b, m.id, cut.has(m.subject) ? 0 : 1), book);
}

function settleHouse(book: Book): Book {
  if (!book.house.claimed || book.house.result) {
    return book;
  }
  const players = playersOf(book);
  const won = cutPlayers(book.event).some(id => copiesIn(book.event.seed, players[id], HOUSE_CARD) > 0);
  return {
    ...book,
    balance: book.balance + (won ? HOUSE_STAKE : 0),
    house: { claimed: true, result: won ? 'won' : 'lost' }
  };
}

/** How far each top cut player went: the champion won, the other finalist made the final, and so on. */
function cutPlacements(event: EventState): Map<number, Placement> {
  const places = new Map<number, Placement>();
  const steps: Placement[] = ['cut', 'top4', 'finals'];
  event.cut.forEach((round, i) => {
    for (const m of round) {
      const loser = m.winner === m.a ? m.b : m.a;
      if (loser !== null && loser !== undefined) {
        places.set(loser, steps[i] ?? 'cut');
      }
    }
  });
  const champ = champion(event);
  if (champ !== null) {
    places.set(champ, 'win');
  }
  return places;
}

/** A day 2 deck's best final standing, as a placement. */
function day2Placement(rank: number, inCutSet: boolean): Placement {
  if (inCutSet) {
    return 'topcut';
  }
  if (rank < 16) {
    return 'top16';
  }
  return rank < 32 ? 'top32' : 'day2';
}

/** Which decks in the counted set run the card, and how far the best of them went. */
function cardOutcome(book: Book, cardIndex: number): CardOutcome {
  const players = playersOf(book);
  const { seed } = book.event;
  const cutPlace = cutPlacements(book.event);
  const order: Placement[] = ['win', 'finals', 'top4', 'cut', 'topcut', 'top16', 'top32', 'day2'];
  const counted =
    tierOf(CARD_LIST[cardIndex]) === 'cut'
      ? [...cutPlace.entries()].map(([id, place]) => ({ id, place }))
      : standings(day2Field(players, book.event.swiss), records(players, book.event.swiss)).map((id, rank) => ({
          id,
          place: day2Placement(rank, cutPlace.has(id))
        }));
  const running = counted
    .map(c => ({ ...c, copies: copiesIn(seed, players[c.id], cardIndex) }))
    .filter(c => c.copies > 0)
    .sort((x, y) => order.indexOf(x.place) - order.indexOf(y.place));
  const best = running[0];
  return { decks: running.length, placement: best?.place ?? 'day2', copies: best?.copies ?? 0 };
}

function settleCardPicks(book: Book): Book {
  const sizes = cardSizes(book);
  let { balance } = book;
  const cardPicks = book.cardPicks.map(p => {
    if (p.result) {
      return p;
    }
    const card = CARD_LIST[p.card];
    const outcome = cardOutcome(book, p.card);
    const multiplier = payoutMultiplier(card, sizes, outcome, p.exact);
    const paid = Math.floor(p.stake * multiplier);
    balance += paid;
    const settled: CardPick = { ...p, result: paid > 0 ? 'won' : 'lost', paid, outcome };
    return settled;
  });
  return { ...book, cardPicks, balance };
}

/** When the lists post: the winning deck, the card picks, and the house offer. */
function settleAtLists(book: Book): Book {
  const champ = champion(book.event);
  if (champ === null) {
    return book;
  }
  return settleHouse(settleCardPicks(settleOne(book, DECK_ID, playersOf(book)[champ].deck)));
}

// ---------------------------------------------------------------- moving on

function openMatches(book: Book): Book {
  const round = currentRound(book.event);
  const tables = roundTables(book.event, round)
    .filter(t => t.b !== null)
    .slice(0, MATCH_TABLES);
  // Priced from records, as the player picks are; a player's hidden strength is never read.
  const now = { played: resultsIn(book.event), recs: records(playersOf(book), book.event.swiss) };
  const seasons = seasonsOf(book);
  const guess = (id: number) => weigh(seasons[id], { points: points(now.recs[id]), played: now.played });
  const markets = tables.map(t => {
    const chance = winChance(guess(t.a), guess(t.b ?? 0));
    return openMarket('match', `match-${round}-${t.table}`, [chance, 1 - chance], {
      subject: t.table,
      round,
      seats: [t.a, t.b ?? 0]
    });
  });
  return { ...book, markets: [...book.markets, ...markets] };
}

/** What one step settles and opens, in order: a finished round's tables, the player picks once the top 8 is set, the next round's tables, and the lists at the end. */
function afterStep(before: EventState, book: Book): Book {
  const { event } = book;
  let next = before.phase === 'playing' ? settleEliminated(settleMatches(book)) : book;
  if (inCut(event) && !inCut(before)) {
    next = settlePlayers(next);
  }
  if (event.phase === 'paired') {
    next = openMatches(next);
  }
  return event.phase === 'done' ? settleAtLists(next) : next;
}

/** The house moves each open featured market to its fair price from the standings, so nobody trades first at a stale one. */
function reprice(book: Book): Book {
  const played = resultsIn(book.event);
  const recs = records(playersOf(book), book.event.swiss);
  const seasons = seasonsOf(book);
  const markets = book.markets.map(m => {
    if ((m.kind !== 'player' && m.kind !== 'day2') || !gate(book, m).open) {
      return m;
    }
    const fair = chancesOf(seasons[m.subject], { points: points(recs[m.subject]), played });
    const q = seed(yesNo(m.kind === 'player' ? fair.top8 : fair.day2), m.b, LIQUIDITY[m.kind].floor);
    return { ...m, q, version: m.version + 1 };
  });
  return { ...book, markets };
}

/** The event one step on: when results post, the house reprices featured players and the crowd trades the deck market. */
export function advance(book: Book): Book {
  const before = book.event;
  const moved = afterStep(before, { ...book, event: step(before, playersOf(book)) });
  // Prices react to results, so a step that posts none leaves them alone.
  if (resultsIn(moved.event) === resultsIn(before)) {
    return moved;
  }
  const priced = reprice(moved);
  return {
    ...priced,
    markets: crowdTrades(priced.event, playersOf(priced), priced.markets, m => gate(priced, m).open)
  };
}
