/**
 * One step of the house: an event's markets brought up to what the live
 * pipeline has published. Pure, so the server runs it inside one guarded batch
 * and the tests run it on recorded rounds.
 *
 * In order: the event's state from the live index; match tables decided or
 * finished; players in or out of day 2, the top 128 and the cut, placed from
 * the final standings (`settlePlayer`), and a player picked before round 1
 * whom round 1 doesn't pair void, so their picks are refunded; the house's
 * reprice of every player pick still open, whenever a round's results are
 * all in, so the change that reopens picks also moves them; a new round's
 * top tables; and the finishes whose lists are in, for the deck and card
 * picks they settle (`tiersListed`). Anything the rounds never decided is
 * void once the final is over.
 *
 * A player's market opens on their first pick (`fieldMarket`), from the
 * field the live poller prices beside the rounds (`priceField`), since
 * pricing a whole field is too much work for a request and keeping a market
 * for every player too much to store.
 * @module shared/draft/sync
 */

import { roundName } from '../live/rounds';
import type { LiveIndex, LiveMatch, LiveRound, LiveSeat } from '../live/types';
import { seatKey } from '../live/view';
import {
  cardSizes,
  gate,
  hitKeys,
  isPlayerMarket,
  type ListOutcomes,
  type Market,
  marketsOf,
  MATCH_TABLES,
  NO_LISTS,
  openMarket,
  parOf,
  tierOffered,
  tierOver,
  TOP_128
} from './book';
import { CARD_TIERS } from './cards';
import { type Chances, chancesOf, type Season, type Standing, weigh, winChance } from './chances';
import {
  carries,
  type EventState,
  inCut,
  LIST_TIERS,
  type ListTier,
  PAIRED_MS,
  type Structure,
  structureFor,
  structureOf
} from './event';
import { type FeaturedFile, type FieldPlayer, LISTS_DAYS, type Records } from './files';
import { seed } from './lmsr';

/** RK9 to the published round: a result can be out this long before the round file shows it. */
export const RESULT_LAG_MS = 2 * 60_000;

/** A player the index doesn't know is priced as the field. */
const UNKNOWN: Season = { events: 0, day2s: 0, topCuts: 0 };

export interface LiveView {
  index: LiveIndex | null;
  /** The round files this step read, by number. */
  rounds: ReadonlyMap<number, LiveRound>;
  /** Records before the event by seat key, when this step read them, to price a new round's tables. */
  records: Records | null;
  /** Every board event's lists, the first event's first; null until all are in. */
  lists: ListOutcomes[] | null;
}

export const seatsOf = (round: LiveRound | undefined): LiveSeat[] => round?.matches.flatMap(m => m.seats) ?? [];

/** The round numbers from `from` to `to`. */
const between = (from: number, to: number) => Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i);

const seatMaps = new WeakMap<LiveRound, Map<string, LiveSeat>>();

/** A player's seat in a round, by seat key; each round is indexed once, since a step asks about dozens of players. */
function seatIn(round: LiveRound | undefined, key: string): LiveSeat | undefined {
  if (!round) {
    return undefined;
  }
  let seats = seatMaps.get(round);
  if (!seats) {
    seats = new Map(seatsOf(round).map(seat => [seatKey(seat), seat]));
    seatMaps.set(round, seats);
  }
  return seats.get(key);
}

const record = (seat: LiveSeat): string => `${seat.wins}-${seat.losses}-${seat.ties}`;
const standingOf = (seat: LiveSeat): Standing => ({ points: seat.points, played: seat.wins + seat.losses + seat.ties });
const isOpen = (market: Market) => market.status === 'open';

/** Whether play has started: a contested table has a result, since a bye is confirmed as soon as the round pairs. */
const hasMatches = (round: LiveRound | undefined) =>
  round?.matches.some(m => m.seats.length === 2 && (m.complete || m.submitted !== undefined)) ?? false;

/** The event as the index and the latest round show it. */
export function nextState(event: EventState, live: LiveView): EventState {
  const { index } = live;
  if (!index) {
    return event;
  }
  const latest = live.rounds.get(index.round);
  const posted = index.round > event.round;
  const fresh = posted && latest !== undefined && !hasMatches(latest);
  const cut = index.cut && index.round >= index.cut.from ? index.cut : undefined;
  return {
    ...event,
    round: index.round,
    // The poller's own signal: a round whose results are only submitted can still change the standings.
    complete: index.complete === true,
    // A round counts as paired until its first contested result, or its time runs out.
    postedAt: posted ? (fresh ? Date.parse(index.updatedAt) : 0) : hasMatches(latest) ? 0 : event.postedAt,
    field: event.field || seatsOf(live.rounds.get(1)).length,
    cut: index.cut,
    stage: cut ? roundName(index.round, cut) : undefined,
    finished: index.finished === true
  };
}

/** A player's open market still at 0-0-0: opened as a step passed round 1, which still refunds them if round 1 didn't seat them. */
const unseen = (m: Market) => isPlayerMarket(m) && isOpen(m) && m.records?.[0] === '0-0-0';

/** In the cut: the last Swiss round's final standings, and every cut round for the final placings. */
const cutRounds = ({ cut, round }: LiveIndex): number[] =>
  cut && round >= cut.from ? between(cut.from - 1, round) : [];

/** The round files a step needs, given the stored state and the index. */
export function roundsWanted(event: EventState, markets: readonly Market[], index: LiveIndex | null): number[] {
  if (!index || index.round === 0) {
    return [];
  }
  const wanted = new Set([index.round]);
  if (event.field === 0 || markets.some(unseen)) {
    wanted.add(1);
  }
  for (const m of marketsOf(markets, 'match').filter(isOpen)) {
    wanted.add(m.round ?? index.round);
  }
  const players = markets.some(m => isPlayerMarket(m) && isOpen(m));
  const day2 = structureOf({ field: event.field || 1000 }).day1 + 1;
  if (players && index.round >= day2) {
    wanted.add(day2);
  }
  const cut = players ? cutRounds(index) : [];
  return [...wanted, ...cut].sort((a, b) => a - b).filter((r, i, all) => r !== all[i - 1]);
}

/** Whether a step needs the records: to price a new round's tables. */
export function recordsWanted(event: EventState, index: LiveIndex | null): boolean {
  return index !== null && index.round > event.round && !index.finished;
}

// ---------------------------------------------------------------- the field

/**
 * The field as the house prices it: every seat (a round's, or the roster's
 * at 0-0) not dropped, with their record and their chances from their season
 * (the field's, for a player the players file doesn't know) in a field of
 * `field`, best chance of the cut first, and a finish their standing
 * decides at 0 or 1 (`decided`; out of the cut on points against `counted`,
 * in day 2 its players with those gone from the round, `day2Seats`). The
 * live poller runs this and publishes it as `draft-featured.json`.
 */
export function priceField(
  seats: readonly LiveSeat[],
  records: Records,
  field = seats.length,
  counted: readonly LiveSeat[] = seats
): FeaturedFile {
  const structure = structureFor(field);
  const price = pricer(structure);
  const above = countAbove(counted);
  const players = seats
    .filter(seat => !seat.dropped)
    .map(seat => {
      const season = records.get(seatKey(seat)) ?? UNKNOWN;
      const now = standingOf(seat);
      return {
        key: seatKey(seat),
        name: seat.name,
        season,
        record: record(seat),
        ...decided(price(season, now), now, structure, above)
      };
    })
    .sort((x, y) => y.cut - x.cut || x.key.localeCompare(y.key));
  return { field, players };
}

/** Chances by season and standing in a structure, each worked out once: most of a field shares a handful of both. */
function pricer(structure: Structure): (season: Season, now: Standing) => Chances {
  const priced = new Map<string, Chances>();
  return (season, now) => {
    const key = `${season.events}:${season.day2s}:${season.topCuts}:${now.points}:${now.played}`;
    const known = priced.get(key) ?? chancesOf(season, structure, now);
    priced.set(key, known);
    return known;
  };
}

/**
 * Chances with each finish a standing already decides at 0 or 1, by the
 * rules the house settles on: in day 1, out of everything short of the line
 * (`outOfDay1`) and into day 2 on it (`intoDay2`); in day 2, out of the cut
 * on points (`outOnPoints`). A finish priced certain doesn't open.
 */
function decided(chances: Chances, now: Standing, structure: Structure, above: (points: number) => number): Chances {
  if (now.played > structure.day1) {
    return above(mostPoints(now, structure)) >= CUT_MOST ? { ...chances, cut: 0 } : chances;
  }
  if (shortOfLine(now, structure)) {
    return { ...chances, day2: 0, t128: 0, cut: 0 };
  }
  return now.points >= structure.line ? { ...chances, day2: 1 } : chances;
}

/** Whether the field was priced as the event stands: after its latest round, once that round's results are all in. */
export const fieldCurrent = (event: EventState, field: FeaturedFile): boolean =>
  (field.round ?? 0) === event.round && (event.round === 0 || field.complete === event.complete);

/** The finishes a player's market can still open on: those the event offers that play hasn't passed. */
function openFinishes(event: EventState): ListTier[] {
  const { day1 } = structureOf(event);
  // Day 1's last results decide day 2 for everyone.
  const day2Open = event.round < day1 || (event.round === day1 && !event.complete);
  return inCut(event) ? [] : LIST_TIERS.filter(tier => tierOffered([event], tier) && (tier !== 'day2' || day2Open));
}

/**
 * A player's market (`{finish}:{seat key}`) as it opens on their first pick,
 * from the field priced as the event stands; null for anyone else, a finish
 * it can't open on, or a field priced before the latest results. The
 * server opens it and a browser quotes it alike, so a quote on it holds.
 */
export function fieldMarket(event: EventState, field: FeaturedFile, id: string): Market | null {
  const [tier, ...rest] = id.split(':');
  const finish = openFinishes(event).find(t => t === tier);
  const key = rest.join(':');
  const p = finish && fieldCurrent(event, field) ? field.players.find(f => f.key === key) : undefined;
  return finish && p && undecided(p[finish]) ? openPlayer(event, finish, p, field.at ?? 0) : null;
}

/** Every market the field would open but those already open (`open`, by ID), as a browser quotes them; best chance of the cut first. */
export function fieldMarkets(event: EventState, field: FeaturedFile, open: ReadonlySet<string>): Market[] {
  const unopened = fieldCurrent(event, field) ? 'current' : 'stale';
  const tiers = openFinishes(event);
  const at = field.at ?? 0;
  return field.players.flatMap(p =>
    tiers.flatMap(tier =>
      open.has(`${tier}:${p.key}`) || !undecided(p[tier]) ? [] : [{ ...openPlayer(event, tier, p, at), unopened }]
    )
  );
}

/** A chance not yet 0 or 1, past the rounding a sum of weighted guesses leaves (0.9999999999999998 for a sure thing). */
const undecided = (chance: number) => chance > 1e-9 && chance < 1 - 1e-9;

function openPlayer(event: EventState, tier: ListTier, p: FieldPlayer, pricedAt: number): Market {
  return openMarket(tier, `${tier}:${p.key}`, yesNo(p[tier]), {
    names: [p.name],
    keys: [p.key],
    records: [p.record ?? '0-0-0'],
    season: p.season,
    par: parOf(tier, p, cardSizes(event).day2),
    pricedAt
  });
}

const yesNo = (chance: number) => [chance, 1 - chance];

// ---------------------------------------------------------------- settling

function settled(market: Market, result: number | 'void'): Market {
  return result === 'void' ? { ...market, status: 'void' } : { ...market, status: 'settled', result };
}

/**
 * A match market once its table is decided: picks from just before the result
 * first showed are refunded, and so is every pick if the table's players
 * changed.
 */
function settleMatch(market: Market, round: LiveRound | undefined): Market {
  const table = round?.matches.find(m => m.table === market.table && m.seats.length === 2);
  if (!round || !table || (!table.complete && table.submitted === undefined)) {
    return market;
  }
  const voidAfter = market.voidAfter ?? Date.parse(round.updatedAt) - RESULT_LAG_MS;
  if (!table.complete) {
    return { ...market, voidAfter };
  }
  // By the players the market opened on, since RK9 can list a table's seats the other way round.
  const keys = market.keys ?? [];
  const same = table.seats.every(seat => keys.includes(seatKey(seat)));
  const winner = table.seats.find(seat => seat.result === 'win');
  const outcome = winner ? keys.indexOf(seatKey(winner)) : -1;
  return settled({ ...market, voidAfter }, same && outcome >= 0 ? outcome : 'void');
}

interface Rounds {
  /** Round 1, when this step read it. */
  first: LiveRound | undefined;
  latest: LiveRound | undefined;
  day2: LiveRound | undefined;
  /** The cut's first round, and the one after, where its byes join. */
  cut: LiveRound | undefined;
  afterCut: LiveRound | undefined;
  /** In the cut, the last Swiss round, whose results are the final standings. */
  last: LiveRound | undefined;
  /** Worked out once a step, as the markets first ask: how many day 2 players have more than `points`. */
  above: (points: number) => number;
  /** Final Swiss places by seat key, once `last` is read. */
  places: () => ReadonlyMap<string, number>;
  /** Final places in the cut by seat key, once the final is over. */
  cutPlaces: () => ReadonlyMap<string, number>;
}

/** Out of day 1: dropped, missing from a day 1 round, or unable to reach the line. */
function outOfDay1(event: EventState, key: string, latest: LiveRound | undefined): boolean {
  const { day1 } = structureOf(event);
  if (!latest || latest.round > day1) {
    return false;
  }
  const seat = seatIn(latest, key);
  if (!seat || seat.dropped) {
    return true;
  }
  return shortOfLine(standingOf(seat), structureOf(event));
}

/** Short of day 2's line even winning every day 1 round left. */
const shortOfLine = ({ points, played }: Standing, { day1, line }: Structure) => points + 3 * (day1 - played) < line;

/** The most points a standing can reach by the end of Swiss. */
const mostPoints = ({ points, played }: Standing, { swiss }: Structure) => points + 3 * Math.max(0, swiss - played);

/** Into day 2 during day 1: already on the line's points, which a player can't lose. */
function intoDay2(event: EventState, key: string, latest: LiveRound | undefined): boolean {
  const seat = latest && latest.round <= structureOf(event).day1 ? seatIn(latest, key) : undefined;
  return seat !== undefined && seat.points >= structureOf(event).line;
}

/**
 * How a finish stands for a player: open (null), out (1), refunded, in and
 * waiting for the final standings (`made`), or in at a place inside its line.
 */
type Finish = null | 1 | 'void' | 'made' | { place: number; line: number };

/** In a finish: at a place once the step knows it, else waiting for it. */
const placed = (place: number | undefined, line: number): Finish => (place === undefined ? 'made' : { place, line });

/**
 * Day 2: out of day 1 or missing from day 2's first round; in on the line's
 * points or in that round, placed from the final standings over day 2's size.
 */
function day2Result(event: EventState, key: string, rounds: Rounds): Finish {
  if (outOfDay1(event, key, rounds.latest) || (rounds.day2 && !seatIn(rounds.day2, key))) {
    return 1;
  }
  if (!rounds.day2 && !intoDay2(event, key, rounds.latest)) {
    return null;
  }
  const line = seatsOf(rounds.day2).length;
  // A day 2 player who dropped before the last round is placed at the line.
  return placed(rounds.last && rounds.day2 ? (rounds.places().get(key) ?? line) : undefined, line);
}

/** The most seats a cut has held, for ruling a player out of it on points before it's known. */
const CUT_MOST = 16;

/** A day 2 player gone from the latest Swiss round, or dropped in it: they play no cut. */
function droppedInDay2(key: string, rounds: Rounds): boolean {
  const { day2, latest } = rounds;
  if (!seatIn(day2, key) || !latest || latest.topCut) {
    return false;
  }
  const seat = seatIn(latest, key);
  return !seat || seat.dropped === true;
}

/**
 * The top 128, a final placing of 128th or better: out with day 2 (it's only
 * offered where day 2 is expected to seat 128) or by dropping, else from the
 * final standings, which also settle ties on the line. Refunded where day 2
 * turns out smaller than 128, as deck picks are.
 */
function t128Result(event: EventState, key: string, rounds: Rounds): Finish {
  if (!tierOffered([event], 't128')) {
    return 'void';
  }
  if (day2Result(event, key, rounds) === 1 || droppedInDay2(key, rounds)) {
    return 1;
  }
  if (!rounds.last) {
    return null;
  }
  const place = rounds.places().get(key) ?? Infinity;
  return place <= TOP_128 && !seatIn(rounds.last, key)?.dropped ? { place, line: TOP_128 } : 1;
}

/** Out of the cut on points: at least `seats` day 2 players already have more than they can reach. */
function outOnPoints(event: EventState, key: string, rounds: Rounds, seats: number): boolean {
  const swiss = rounds.latest?.topCut ? rounds.last : rounds.latest;
  const me = seatIn(swiss, key) ?? seatIn(rounds.day2, key);
  if (!me || !rounds.day2) {
    return false;
  }
  return rounds.above(mostPoints(standingOf(me), structureOf(event))) >= seats;
}

/**
 * The cut: in once its first round or the next seats them (a bye in an
 * asymmetric cut plays from the second), placed once the final is over; out
 * with day 2, by dropping, on points, or once the second round is out without
 * them.
 */
function cutResult(event: EventState, key: string, rounds: Rounds): Finish {
  if (seatIn(rounds.cut, key) || seatIn(rounds.afterCut, key)) {
    return placed(rounds.cutPlaces().get(key), rounds.cutPlaces().size);
  }
  if (day2Result(event, key, rounds) === 1 || rounds.afterCut || droppedInDay2(key, rounds)) {
    return 1;
  }
  return outOnPoints(event, key, rounds, CUT_MOST) ? 1 : null;
}

const RESULTS: Record<ListTier, typeof day2Result> = { day2: day2Result, t128: t128Result, cut: cutResult };

/** A player's market moved on by how its finish stands. */
function finished(market: Market, finish: Finish): Market {
  if (finish === null) {
    return market;
  }
  if (finish === 'made') {
    return market.made ? market : { ...market, made: true };
  }
  return typeof finish === 'object' ? { ...settled(market, 0), ...finish } : settled(market, finish);
}

function settlePlayer(event: EventState, market: Market, rounds: Rounds): Market {
  const key = market.keys?.[0] ?? '';
  // Opened from the roster but not paired in round 1: void, so picks on them are refunded.
  if (rounds.first && unseen(market) && !seatIn(rounds.first, key)) {
    return settled(market, 'void');
  }
  const seat = seatIn(rounds.latest, key);
  const shown = seat ? { ...market, records: [record(seat)] } : market;
  return market.kind === 'match' ? shown : finished(shown, RESULTS[market.kind](event, key, rounds));
}

/** A value worked out the first time it's asked for, then kept. */
function once<T>(make: () => T): () => T {
  let kept: { value: T } | undefined;
  return () => (kept ??= { value: make() }).value;
}

/**
 * Day 2's players as far as the step knows them: each one's seat in the
 * latest Swiss round, or for anyone gone from it since (a drop keeps its
 * points in the standings), their seat at the start of day 2.
 */
export function day2Seats(swiss: LiveRound | undefined, day2: LiveRound | undefined): LiveSeat[] {
  const gone = seatsOf(day2).filter(seat => !seatIn(swiss, seatKey(seat)));
  return [...seatsOf(swiss), ...gone];
}

/** How many of the seats have more than a points total, by total. */
function countAbove(seats: readonly LiveSeat[]): (points: number) => number {
  const at: number[] = [];
  for (const seat of seats) {
    at[seat.points] = (at[seat.points] ?? 0) + 1;
  }
  const more: number[] = [];
  for (let p = at.length - 1, sum = 0; p >= 0; p -= 1) {
    more[p] = sum;
    sum += at[p] ?? 0;
  }
  return points => (points < 0 ? seats.length : (more[points] ?? 0));
}

/** The final Swiss places: the last round's seats by points, then in the order RK9 paired them, which follows its standings. */
function finalPlaces(last: LiveRound | undefined): Map<string, number> {
  const rows = (last?.matches ?? []).flatMap(m => m.seats.map(seat => ({ seat, table: m.table || Infinity })));
  rows.sort((a, b) => b.seat.points - a.seat.points || a.table - b.table);
  return new Map(rows.map((row, i) => [seatKey(row.seat), i + 1]));
}

/**
 * The final places in the cut: by the round each player went out in (the
 * final's winner furthest), then by Swiss place. Empty unless every cut
 * round is read.
 */
function cutPlaces(cuts: readonly (LiveRound | undefined)[], places: ReadonlyMap<string, number>): Map<string, number> {
  if (cuts.length === 0 || !cuts.every(round => round !== undefined)) {
    return new Map();
  }
  const reached = new Map<string, number>();
  cuts.forEach((round, i) =>
    seatsOf(round).forEach(seat =>
      reached.set(seatKey(seat), i + (seat.result === 'win' && i === cuts.length - 1 ? 2 : 1))
    )
  );
  const swiss = (key: string) => places.get(key) ?? Infinity;
  const order = [...reached.keys()].sort(
    (a, b) => (reached.get(b) ?? 0) - (reached.get(a) ?? 0) || swiss(a) - swiss(b)
  );
  return new Map(order.map((key, i) => [key, i + 1]));
}

function playerRounds(event: EventState, rounds: ReadonlyMap<number, LiveRound>): Rounds {
  const { cut } = event;
  const from = cut && inCut(event) ? cut.from : NaN;
  const { day1 } = structureOf(event);
  const latest = rounds.get(event.round);
  const day2 = event.round > day1 ? rounds.get(day1 + 1) : undefined;
  const last = rounds.get(from - 1);
  const places = once(() => finalPlaces(last));
  const above = once(() => countAbove(day2Seats(latest?.topCut ? last : latest, day2)));
  const cuts = event.finished ? between(from, event.round).map(r => rounds.get(r)) : [];
  return {
    first: rounds.get(1),
    latest,
    day2,
    cut: rounds.get(from),
    afterCut: event.round > from ? rounds.get(from + 1) : undefined,
    last,
    above: points => above()(points),
    places,
    cutPlaces: once(() => cutPlaces(cuts, places()))
  };
}

// ---------------------------------------------------------------- pricing

/** Every open player pick moved to its fair price from the standings, with a new version so old quotes are refused. */
function reprice(
  event: EventState,
  market: Market,
  { latest, price, now }: { latest: LiveRound | undefined; price: ReturnType<typeof pricer>; now: number }
): Market {
  const seat = seatIn(latest, market.keys?.[0] ?? '');
  if (market.kind === 'match' || !seat || !gate(event, market, now).open) {
    return market;
  }
  const fair = price(market.season ?? UNKNOWN, standingOf(seat));
  const q = seed(yesNo(fair[market.kind]), market.b, 0.03);
  const par = parOf(market.kind, fair, cardSizes(event).day2);
  return { ...market, q, par, version: market.version + 1, pricedAt: now };
}

type Paired = LiveMatch & { seats: [LiveSeat, LiveSeat] };

/**
 * The tables a round opens, by table: in the top cut every one; in Swiss the
 * `MATCH_TABLES` with the most points between their players, then the most
 * day 2s and top cuts in their seasons, the lowest-numbered first where that ties.
 */
function tablesFor(event: EventState, latest: LiveRound, records: Records): Paired[] {
  const paired = latest.matches.filter((m): m is Paired => m.seats.length === 2 && m.table > 0);
  if (inCut(event)) {
    return paired.sort((a, b) => a.table - b.table);
  }
  const sum = (m: Paired, of: (seat: LiveSeat) => number) => m.seats.reduce((total, seat) => total + of(seat), 0);
  const season = (seat: LiveSeat) => {
    const known = records.get(seatKey(seat));
    return known ? known.day2s + known.topCuts : 0;
  };
  const points = (seat: LiveSeat) => seat.points;
  return paired
    .sort((a, b) => sum(b, points) - sum(a, points) || sum(b, season) - sum(a, season) || a.table - b.table)
    .slice(0, MATCH_TABLES)
    .sort((a, b) => a.table - b.table);
}

/** A round's tables that just paired (`tablesFor`), priced from the players' records and standings. */
function openMatches(event: EventState, latest: LiveRound, records: Records): Market[] {
  const structure = structureOf(event);
  const guess = (seat: LiveSeat) => weigh(records.get(seatKey(seat)) ?? UNKNOWN, standingOf(seat), structure);
  return tablesFor(event, latest, records).map(m => {
    const chance = winChance(guess(m.seats[0]), guess(m.seats[1]));
    return openMarket('match', `match:${latest.round}:${m.table}`, [chance, 1 - chance], {
      names: m.seats.map(seat => seat.name),
      keys: m.seats.map(seatKey),
      records: m.seats.map(record),
      round: latest.round,
      table: m.table,
      stage: inCut(event) ? roundName(latest.round, event.cut) : undefined
    });
  });
}

/**
 * When an event's lists count as final though the release never said so: the
 * producer's last rewrite, and the days a weekend's events start apart.
 */
export const listsFinal = (event: EventState): number =>
  Date.parse(`${event.firstDay}T00:00:00Z`) + (LISTS_DAYS + 3) * 86_400_000;

/**
 * The tiers whose deck and card picks all settle now: at every board event,
 * the tier's lists all count or are final (book `settleDeck` and
 * `settleListed` refund what they leave undecided), and any the event already
 * settles.
 */
export function tiersListed(event: EventState, lists: readonly ListOutcomes[], now: number): ListTier[] {
  const final = now >= listsFinal(event);
  return LIST_TIERS.filter(t => event.listed.includes(t) || final || lists.every(l => tierOver(l, t)));
}

/** How many card picks the lists decide in the tiers not `listed` (book `hitKeys`). */
const hitsIn = (lists: readonly ListOutcomes[], listed: readonly ListTier[]) =>
  hitKeys(
    lists,
    CARD_TIERS.filter(t => !listed.includes(t))
  ).length;

/** The board events, by RK9 ID, that a read of the board's lists found none for and counted as empty (`NO_LISTS`). */
function emptyOf(event: EventState, lists: readonly ListOutcomes[]): string[] | undefined {
  const empty = [event.rk9Id, ...(event.with ?? []).map(w => w.rk9Id)].filter((_, i) => lists[i] === NO_LISTS);
  return empty.length > 0 ? empty : undefined;
}

/**
 * Whether a finished event still waits on its lists for a tier. Only the
 * event carrying the board's deck and card picks does (event `carries`).
 */
export function listsWanted(event: EventState): boolean {
  return carries(event) && event.listed.length < LIST_TIERS.length;
}

/** Whether the lists decide what the stored event hasn't: a tier, or a card pick's hit in a tier still waiting. */
export function listsNews(event: EventState, lists: readonly ListOutcomes[], now: number): boolean {
  const listed = tiersListed(event, lists, now);
  return listed.length > event.listed.length || hitsIn(lists, listed) > (event.hits ?? 0);
}

function marketStep(before: EventState, event: EventState, live: LiveView, now: number): (market: Market) => Market {
  const rounds = playerRounds(event, live.rounds);
  const results = event.complete && (event.round !== before.round || !before.complete);
  const repricing = { latest: rounds.latest, price: pricer(structureOf(event)), now };
  return market => {
    if (!isOpen(market)) {
      return market;
    }
    if (market.kind === 'match') {
      return settleMatch(market, live.rounds.get(market.round ?? 0));
    }
    const next = settlePlayer(event, market, rounds);
    return results && isOpen(next) ? reprice(event, next, repricing) : next;
  };
}

function newMarkets(span: { before: EventState; event: EventState }, live: LiveView, now: number) {
  const { before, event } = span;
  const latest = live.rounds.get(event.round);
  if ((!latest && event.round > 0) || event.finished) {
    return [];
  }
  const pairing = latest && event.round > before.round && event.postedAt > 0 && now < event.postedAt + PAIRED_MS;
  return pairing ? openMatches(event, latest, live.records ?? new Map()) : [];
}

/** The event and its markets brought up to the live view. Markets come back in their order, new ones last. */
export function advance(
  before: EventState,
  markets: readonly Market[],
  live: LiveView,
  now: number
): { event: EventState; markets: Market[] } {
  const event = nextState(before, live);
  // Once the final is over nothing more is published, so whatever the rounds left undecided is refunded.
  const ended = (m: Market) => (event.finished && isOpen(m) ? settled(m, 'void') : m);
  const moved = markets.map(marketStep(before, event, live, now)).map(ended);
  const lists = event.finished ? live.lists : null;
  const listed = lists ? tiersListed(before, lists, now) : before.listed;
  const hits = lists ? hitsIn(lists, listed) : before.hits;
  const empty = lists ? emptyOf(before, lists) : before.empty;
  return {
    event: { ...event, listed, hits, empty },
    markets: [...moved, ...newMarkets({ before, event }, live, now)]
  };
}
