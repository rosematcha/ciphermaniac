/**
 * How the prototype's made-up event moves: one step at a time, the way the
 * live poller sees a real one. Each step either pairs a round (play starts)
 * or posts its results (play stops). Day 1 ends overnight; the top 8 plays
 * after the last Swiss round.
 * @module src/pages/draft/event
 */

import {
  CUT_SIZE,
  cutPairings,
  DAY1_ROUNDS,
  day2Field,
  eventRng,
  type Match,
  nextCutPairings,
  pair,
  play,
  playCut,
  type Player,
  records,
  standings,
  SWISS_ROUNDS
} from './sim';

/**
 * - `pre`: before round 1.
 * - `paired`: a round's pairings are out and play hasn't started.
 * - `playing`: a round is under way.
 * - `between`: the last round is finished and the next isn't paired.
 * - `overnight`: day 1 is over and day 2 hasn't started.
 * - `done`: the final is over.
 */
export type Phase = 'pre' | 'paired' | 'playing' | 'between' | 'overnight' | 'done';

export interface EventState {
  seed: number;
  phase: Phase;
  /** Swiss rounds, finished or in play. */
  swiss: Match[][];
  /** Top cut rounds, finished or in play. */
  cut: Match[][];
}

export function newEvent(seed: number): EventState {
  return { seed, phase: 'pre', swiss: [], cut: [] };
}

/** The Swiss round in play or last finished; 0 before round 1. */
export function swissRound(event: EventState): number {
  return event.swiss.length;
}

export function inCut(event: EventState): boolean {
  return event.cut.length > 0;
}

/** The round in play or last paired, counting top cut rounds after the Swiss. */
export function currentRound(event: EventState): number {
  return event.swiss.length + event.cut.length;
}

/** A round's tables by its number, Swiss or top cut. */
export function roundTables(event: EventState, round: number): Match[] {
  return round <= event.swiss.length
    ? (event.swiss[round - 1] ?? [])
    : (event.cut[round - event.swiss.length - 1] ?? []);
}

/** Swiss rounds whose results are in. */
export function resultsIn(event: EventState): number {
  return event.swiss.filter(round => round.every(match => match.winner !== undefined)).length;
}

function pairSwiss(event: EventState, players: readonly Player[]): EventState {
  const round = event.swiss.length + 1;
  const ids = round > DAY1_ROUNDS ? day2Field(players, event.swiss) : players.map(p => p.id);
  const matches = pair(ids, records(players, event.swiss), eventRng(event.seed, round));
  return { ...event, phase: 'paired', swiss: [...event.swiss, matches] };
}

function pairCut(event: EventState, players: readonly Player[]): EventState {
  const field = day2Field(players, event.swiss);
  const seeded = standings(field, records(players, event.swiss)).slice(0, CUT_SIZE);
  return { ...event, phase: 'paired', cut: [cutPairings(seeded)] };
}

function finishSwiss(event: EventState, players: readonly Player[]): EventState {
  const round = event.swiss.length;
  const played = play(event.swiss[round - 1], players, eventRng(event.seed, 100 + round));
  const swiss = [...event.swiss.slice(0, -1), played];
  return { ...event, swiss, phase: round === DAY1_ROUNDS ? 'overnight' : 'between' };
}

function finishCut(event: EventState, players: readonly Player[]): EventState {
  const index = event.cut.length - 1;
  const played = playCut(event.cut[index], players, eventRng(event.seed, 200 + index));
  const cut = [...event.cut.slice(0, -1), played];
  if (played.length === 1) {
    return { ...event, cut, phase: 'done' };
  }
  return { ...event, cut: [...cut, nextCutPairings(played)], phase: 'paired' };
}

function startNext(event: EventState, players: readonly Player[]): EventState {
  return swissRound(event) < SWISS_ROUNDS ? pairSwiss(event, players) : pairCut(event, players);
}

/** The event one step on. */
export function step(event: EventState, players: readonly Player[]): EventState {
  if (event.phase === 'playing') {
    return inCut(event) ? finishCut(event, players) : finishSwiss(event, players);
  }
  if (event.phase === 'paired') {
    return { ...event, phase: 'playing' };
  }
  return event.phase === 'done' ? event : startNext(event, players);
}

/** The champion's id once the final is over. */
export function champion(event: EventState): number | null {
  const final = event.cut.at(-1);
  return event.phase === 'done' && final ? (final[0].winner ?? final[0].a) : null;
}

/** Everyone who made the top cut. */
export function cutPlayers(event: EventState): number[] {
  return event.cut[0]?.flatMap(match => (match.b === null ? [match.a] : [match.a, match.b])) ?? [];
}
