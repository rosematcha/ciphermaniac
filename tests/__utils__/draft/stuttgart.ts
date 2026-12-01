/**
 * Stuttgart 2027 as the live poller published it (trimmed to the top tables
 * and ten players' tables), its players file, and its lists' outcomes from the
 * production release; with São Paulo's card book.
 */

import { readFileSync } from 'node:fs';

import type { CardBook } from '../../../shared/draft/cards';
import { readLists, readPlayers } from '../../../shared/draft/files';
import type { LiveIndex, LiveRound } from '../../../shared/live/types';

const read = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../../fixtures/draft/${name}`, import.meta.url), 'utf8'));

export const FIXTURE = read('stuttgart-2027.json') as {
  index: LiveIndex;
  field: number;
  rounds: Record<string, LiveRound>;
  players: unknown;
};
export const BOOK_JSON = read('sao-paulo-cards.json') as CardBook;
export const LISTS_JSON = read('stuttgart-lists.json');
export const LISTS = readLists(LISTS_JSON)!;
export const RECORDS = readPlayers(FIXTURE.players)!;
/** How many players the players file holds. */
export const PLAYER_ROWS = Object.keys((FIXTURE.players as { players: object }).players).length;

/** A round's play takes about this long; a just-paired round is shown as posted this long before its last result. */
export const ROUND_MS = 60 * 60_000;

/** A round as it looks when it has just paired: no results, and each record the one going into it. */
export function paired(round: LiveRound): LiveRound {
  const back = { win: [1, 0, 0, 3], loss: [0, 1, 0, 0], tie: [0, 0, 1, 1] } as const;
  return {
    ...round,
    updatedAt: new Date(Date.parse(round.updatedAt) - ROUND_MS).toISOString(),
    matches: round.matches.map(m => ({
      table: m.table,
      complete: false,
      seats: m.seats.map(({ result, dropped: _, ...seat }) => {
        const [w, l, t, p] = result ? back[result] : [0, 0, 0, 0];
        return { ...seat, wins: seat.wins - w, losses: seat.losses - l, ties: seat.ties - t, points: seat.points - p };
      })
    }))
  };
}

export const roundOf = (n: number, complete: boolean): LiveRound =>
  complete ? FIXTURE.rounds[n] : paired(FIXTURE.rounds[n]);

/** The live index while round `n` is paired or once it's complete; the event finishes with the final. */
export function indexAt(n: number, complete: boolean): LiveIndex {
  return {
    ...FIXTURE.index,
    round: n,
    hash: `r${n}${complete ? '-done' : ''}`,
    playing: complete ? 0 : 1,
    complete: complete ? true : undefined,
    updatedAt: roundOf(n, complete).updatedAt,
    cut: n >= FIXTURE.index.cut!.from ? FIXTURE.index.cut : undefined,
    finished: n === 18 && complete ? true : undefined
  };
}
