/**
 * Where a real event stands for Draft, read from the live pipeline's index and
 * rounds (`live/v1/{slug}/`). RK9 numbers rounds straight through day 2 and the
 * top cut, and shows no start time, so a round counts as paired (not yet
 * started) for a few minutes after its pairings post.
 *
 * Day 1's length and the day 2 line come from the round 1 field, by the
 * handbook's rule (5.5.6.2, rev. 2026-09-01): up to 128 players play 7 rounds
 * and need 13 points, up to 4,096 play 8 and need 16, more play 9 and need 19.
 * Day 2's length is only known once the top cut starts, so pricing estimates
 * it: six rounds over 2,048 players (Stuttgart, 2,698: 14 Swiss rounds), else
 * five.
 * @module shared/draft/event
 */

import type { LiveCut, LiveEventKind } from '../live/types';

/** How long after its pairings post a round counts as not yet started. */
export const PAIRED_MS = 5 * 60_000;

/**
 * - `pre`: before round 1's pairings.
 * - `paired`: a round's pairings are out and play hasn't started.
 * - `playing`: a round is under way.
 * - `between`: the last round is finished and the next isn't paired.
 * - `overnight`: day 1 is over and day 2 hasn't paired.
 * - `done`: the final is over.
 */
export type Phase = 'pre' | 'paired' | 'playing' | 'between' | 'overnight' | 'done';

export interface Structure {
  /** Players in round 1. */
  field: number;
  day1: number;
  /** Points that make day 2. */
  line: number;
  /** Swiss rounds, day 2 included. */
  swiss: number;
}

export interface EventState {
  slug: string;
  name: string;
  kind: LiveEventKind;
  /** RK9's tournament ID, which names the lists' outcomes. */
  rk9Id: string;
  firstDay: string;
  /** The latest round posted; 0 before round 1. */
  round: number;
  /** Every table in that round has a confirmed result. */
  complete: boolean;
  /** When that round's pairings posted (ms), or 0 when it was first seen already under way. */
  postedAt: number;
  /** Players in round 1; 0 before it pairs. */
  field: number;
  cut?: LiveCut;
  /** The top cut round's name (`Top 8`, `Final`) while the cut is on. */
  stage?: string;
  finished: boolean;
  /** The lists are in and the deck, card and house picks are settled. */
  listed: boolean;
}

export function structureFor(field: number): Structure {
  const [day1, line] = field <= 128 ? [7, 13] : field <= 4096 ? [8, 16] : [9, 19];
  return { field, day1, line, swiss: day1 + (field > 2048 ? 6 : 5) };
}

export const structureOf = (event: Pick<EventState, 'field'>): Structure => structureFor(event.field);

export function inCut(event: Pick<EventState, 'cut' | 'round'>): boolean {
  return event.cut !== undefined && event.round >= event.cut.from;
}

/** Swiss rounds with every result in. */
export function swissPlayed(event: EventState): number {
  if (inCut(event)) {
    return (event.cut?.from ?? 1) - 1;
  }
  return event.complete ? event.round : Math.max(0, event.round - 1);
}

/** The first top cut round with eight players left: the top 8. */
export function topEightRound(cut: LiveCut): number {
  return cut.from + Math.max(0, Math.round(Math.log2(cut.size / 8)));
}

export function phaseAt(event: EventState, now: number): Phase {
  if (event.finished) {
    return 'done';
  }
  if (event.round === 0) {
    return 'pre';
  }
  if (!event.complete) {
    return now < event.postedAt + PAIRED_MS ? 'paired' : 'playing';
  }
  return !inCut(event) && event.round === structureOf(event).day1 ? 'overnight' : 'between';
}
