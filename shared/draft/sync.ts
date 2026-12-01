/**
 * One step of the house: an event's markets brought up to what the live
 * pipeline has published. Pure, so the server runs it inside one guarded batch
 * and the tests run it on recorded rounds.
 *
 * In order: the event's state from the live index; the featured players, once
 * round 1 pairs (the roster is whoever round 1 pairs, so player picks open with
 * it and first take picks between rounds 1 and 2); match tables decided or
 * finished; featured players in or out of day 2 and the top 8; the house's
 * reprice of every player pick still open, whenever a round's results are all
 * in, so the change that reopens picks also moves them; a new round's top
 * tables; and the deck market from the lists. A dropped player settles as no,
 * and anything the rounds never decided is void once the final is over.
 * @module shared/draft/sync
 */

import { roundName } from '../live/rounds';
import type { LiveIndex, LiveMatch, LiveRound, LiveSeat } from '../live/types';
import { seatKey } from '../live/view';
import { FEATURED_PLAYERS, gate, type ListOutcomes, type Market, marketsOf, MATCH_TABLES, openMarket } from './book';
import { type Chances, chancesOf, type Season, type Standing, weigh, winChance } from './chances';
import { type EventState, inCut, PAIRED_MS, structureOf, topEightRound } from './event';
import { seed } from './lmsr';

/** RK9 to the published round: a result can be out this long before the round file shows it. */
export const RESULT_LAG_MS = 2 * 60_000;

/** A player the index doesn't know is priced as the field. */
const UNKNOWN: Season = { events: 0, day2s: 0, topCuts: 0 };

export interface LiveView {
  index: LiveIndex | null;
  /** The round files this step read, by number. */
  rounds: ReadonlyMap<number, LiveRound>;
  /** Records before the event by seat key, when this step read them. */
  records: ReadonlyMap<string, Season> | null;
  lists: ListOutcomes | null;
}

const seatsOf = (round: LiveRound | undefined): LiveSeat[] => round?.matches.flatMap(m => m.seats) ?? [];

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

/** The round files a step needs, given the stored state and the index. */
export function roundsWanted(event: EventState, markets: readonly Market[], index: LiveIndex | null): number[] {
  if (!index || index.round === 0) {
    return [];
  }
  const wanted = new Set([index.round]);
  if (event.field === 0) {
    wanted.add(1);
  }
  for (const m of marketsOf(markets, 'match').filter(isOpen)) {
    wanted.add(m.round ?? index.round);
  }
  const players = markets.some(m => (m.kind === 'player' || m.kind === 'day2') && isOpen(m));
  const day2 = structureOf({ field: event.field || 1000 }).day1 + 1;
  if (players && index.round >= day2) {
    wanted.add(day2);
  }
  if (players && index.cut && index.round >= index.cut.from) {
    wanted.add(index.cut.from);
    wanted.add(Math.min(index.round, topEightRound(index.cut)));
  }
  return [...wanted].sort((a, b) => a - b);
}

/** Whether a step needs the records: to feature players, or to price a new round's tables. */
export function recordsWanted(event: EventState, markets: readonly Market[], index: LiveIndex | null): boolean {
  if (!index || index.round === 0 || index.finished) {
    return false;
  }
  const unfeatured = !markets.some(m => m.kind === 'player');
  return (unfeatured && index.round <= structureOf({ field: event.field || 1000 }).day1) || index.round > event.round;
}

// ---------------------------------------------------------------- featured players

function feature(event: EventState, latest: LiveRound, records: ReadonlyMap<string, Season>): Market[] {
  const structure = structureOf(event);
  // Most of the field shares a handful of records and standings, so each is priced once.
  const priced = new Map<string, Chances>();
  const price = (season: Season, now: Standing) => {
    const key = `${season.events}:${season.day2s}:${season.topCuts}:${now.points}:${now.played}`;
    const known = priced.get(key) ?? chancesOf(season, structure, now);
    priced.set(key, known);
    return known;
  };
  const featured = seatsOf(latest)
    .filter(seat => !seat.dropped && records.has(seatKey(seat)))
    .map(seat => {
      const season = records.get(seatKey(seat)) ?? UNKNOWN;
      return { seat, season, chances: price(season, standingOf(seat)) };
    })
    .sort((x, y) => y.chances.top8 - x.chances.top8 || seatKey(x.seat).localeCompare(seatKey(y.seat)))
    .slice(0, FEATURED_PLAYERS);
  const about = (seat: LiveSeat, season: Season) => ({
    names: [seat.name],
    keys: [seatKey(seat)],
    records: [record(seat)],
    season
  });
  return [
    ...featured.map(f =>
      openMarket('player', `player:${seatKey(f.seat)}`, yesNo(f.chances.top8), about(f.seat, f.season))
    ),
    ...featured.map(f => openMarket('day2', `day2:${seatKey(f.seat)}`, yesNo(f.chances.day2), about(f.seat, f.season)))
  ];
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
  latest: LiveRound | undefined;
  day2: LiveRound | undefined;
  cut: LiveRound | undefined;
  top8: LiveRound | undefined;
}

/** Out of day 1: dropped, missing from a day 1 round, or unable to reach the line. */
function outOfDay1(event: EventState, key: string, latest: LiveRound | undefined): boolean {
  const { day1, line } = structureOf(event);
  if (!latest || latest.round > day1) {
    return false;
  }
  const seat = seatIn(latest, key);
  if (!seat || seat.dropped) {
    return true;
  }
  const { points, played } = standingOf(seat);
  return points + 3 * (day1 - played) < line;
}

/** Into day 2 during day 1: already on the line's points, which a player can't lose. */
function intoDay2(event: EventState, key: string, latest: LiveRound | undefined): boolean {
  const seat = latest && latest.round <= structureOf(event).day1 ? seatIn(latest, key) : undefined;
  return seat !== undefined && seat.points >= structureOf(event).line;
}

/** Whether a featured player made day 2 (0) or not (1), or null while it's open. */
function day2Result(event: EventState, key: string, rounds: Rounds): number | null {
  if (outOfDay1(event, key, rounds.latest)) {
    return 1;
  }
  if (intoDay2(event, key, rounds.latest)) {
    return 0;
  }
  return rounds.day2 ? Number(!seatIn(rounds.day2, key)) : null;
}

/** Whether a featured player made the top 8 (0) or not (1), or null while it's open. */
function top8Result(event: EventState, key: string, rounds: Rounds): number | null {
  if (day2Result(event, key, rounds) === 1) {
    return 1;
  }
  const latest = rounds.latest && !rounds.latest.topCut ? seatIn(rounds.latest, key) : undefined;
  const droppedInDay2 = rounds.latest !== undefined && !rounds.latest.topCut && (!latest || latest.dropped === true);
  if (rounds.day2 && droppedInDay2) {
    return 1;
  }
  if (rounds.cut && !seatIn(rounds.cut, key)) {
    return 1;
  }
  return rounds.top8 ? Number(!seatIn(rounds.top8, key)) : null;
}

function settlePlayer(event: EventState, market: Market, rounds: Rounds): Market {
  const key = market.keys?.[0] ?? '';
  const result = market.kind === 'day2' ? day2Result(event, key, rounds) : top8Result(event, key, rounds);
  const seat = seatIn(rounds.latest, key);
  const shown = seat ? { ...market, records: [record(seat)] } : market;
  return result === null ? shown : settled(shown, result);
}

function playerRounds(event: EventState, rounds: ReadonlyMap<number, LiveRound>): Rounds {
  const { cut } = event;
  const top8 = cut && event.round >= topEightRound(cut) ? rounds.get(topEightRound(cut)) : undefined;
  return {
    latest: rounds.get(event.round),
    day2: event.round > structureOf(event).day1 ? rounds.get(structureOf(event).day1 + 1) : undefined,
    cut: cut && inCut(event) ? rounds.get(cut.from) : undefined,
    top8
  };
}

// ---------------------------------------------------------------- pricing

/** Every open player pick moved to its fair price from the standings, with a new version so old quotes are refused. */
function reprice(event: EventState, market: Market, latest: LiveRound | undefined, now: number): Market {
  const seat = seatIn(latest, market.keys?.[0] ?? '');
  if ((market.kind !== 'player' && market.kind !== 'day2') || !seat || !gate(event, market, now).open) {
    return market;
  }
  const fair = chancesOf(market.season ?? UNKNOWN, structureOf(event), standingOf(seat));
  const q = seed(yesNo(market.kind === 'player' ? fair.top8 : fair.day2), market.b, 0.03);
  return { ...market, q, version: market.version + 1 };
}

/** The top tables of a round that just paired, priced from the players' records and standings. */
function openMatches(event: EventState, latest: LiveRound, records: ReadonlyMap<string, Season>): Market[] {
  const structure = structureOf(event);
  const guess = (seat: LiveSeat) => weigh(records.get(seatKey(seat)) ?? UNKNOWN, standingOf(seat), structure);
  return latest.matches
    .filter((m): m is LiveMatch & { seats: [LiveSeat, LiveSeat] } => m.seats.length === 2 && m.table > 0)
    .sort((a, b) => a.table - b.table)
    .slice(0, MATCH_TABLES)
    .map(m => {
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

/** The deck market once the lists name the champion's deck; any deck the book doesn't track is the last outcome. */
function settleDeck(market: Market, lists: ListOutcomes): Market {
  const fold = (label: string) => label.trim().toLowerCase();
  const tracked = market.names.slice(0, -1).findIndex(name => fold(name) === fold(lists.winner ?? ''));
  return settled(market, tracked < 0 ? market.names.length - 1 : tracked);
}

function marketStep(before: EventState, event: EventState, live: LiveView, now: number): (market: Market) => Market {
  const rounds = playerRounds(event, live.rounds);
  const results = event.complete && (event.round !== before.round || !before.complete);
  return market => {
    if (!isOpen(market)) {
      return market;
    }
    if (market.kind === 'match') {
      return settleMatch(market, live.rounds.get(market.round ?? 0));
    }
    if (market.kind === 'deck') {
      return event.finished && live.lists ? settleDeck(market, live.lists) : market;
    }
    const next = settlePlayer(event, market, rounds);
    return results && isOpen(next) ? reprice(event, next, rounds.latest, now) : next;
  };
}

function newMarkets(
  span: { before: EventState; event: EventState },
  markets: readonly Market[],
  live: LiveView,
  now: number
) {
  const { before, event } = span;
  const latest = live.rounds.get(event.round);
  if (!latest || event.finished) {
    return [];
  }
  // Without the players file nobody can be featured yet (a later step tries again); tables price everyone as the field.
  const featuring =
    live.records !== null &&
    !markets.some(m => m.kind === 'player') &&
    event.round <= structureOf(event).day1 &&
    event.field > 0;
  const pairing = event.round > before.round && event.postedAt > 0 && now < event.postedAt + PAIRED_MS;
  return [
    ...(featuring && live.records ? feature(event, latest, live.records) : []),
    ...(pairing ? openMatches(event, latest, live.records ?? new Map()) : [])
  ];
}

/** The event and its markets brought up to the live view. Markets come back in their order, new ones last. */
export function advance(
  before: EventState,
  markets: readonly Market[],
  live: LiveView,
  now: number
): { event: EventState; markets: Market[] } {
  const event = nextState(before, live);
  // Once the final is over nothing more is published, so whatever the rounds left undecided is refunded; the deck waits for the lists.
  const ended = (m: Market) => (event.finished && isOpen(m) && m.kind !== 'deck' ? settled(m, 'void') : m);
  const moved = markets.map(marketStep(before, event, live, now)).map(ended);
  const listed = event.finished && live.lists !== null;
  return {
    event: { ...event, listed: before.listed || listed },
    markets: [...moved, ...newMarkets({ before, event }, moved, live, now)]
  };
}
