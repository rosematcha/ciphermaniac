/**
 * `archetypes/{base}/rounds.json`: every round an archetype's pilots played,
 * keyed to their row in the scope's `lists.json`, so the Matchups tab can
 * recount its matchups under the finish and card filters All cards and Lists
 * use. About 15 KB gzipped for the most-played deck at a Regional, against
 * 800 KB for the event's whole playerMatches.json.
 * @module shared/data/reports/archetypeRounds
 */

import { isGenericArchetypeName } from '../../analysis/archetypeClassifier';

export const ARCHETYPE_ROUNDS_SCHEMA_VERSION = 1;

/** A round's result from the pilot's side; the payload stores its index. */
export const ROUND_RESULTS = ['loss', 'win', 'tie', 'double_loss'] as const;
export type RoundResult = (typeof ROUND_RESULTS)[number];

/**
 * One round: the pilot's row in `lists.json` (-1 when they published no list),
 * the opponent's archetype (an index into `opponents`) and the result (an
 * index into {@link ROUND_RESULTS}).
 */
export type RoundRow = [list: number, opponent: number, result: number];

export interface ArchetypeRoundsPayload {
  schemaVersion: number;
  opponents: string[];
  rounds: RoundRow[];
}

/** One round from a pilot's side, before it is keyed to a list. */
export interface PilotRound {
  opponent: string | null;
  result: RoundResult;
}

/**
 * Encode an archetype's rounds. Rounds against an unknown or generic ("Other")
 * deck are left out, as the matchup tables leave them out.
 * @param pilots - Each pilot's list row and rounds
 * @returns The payload, or null when no round names a real opponent
 */
export function encodeRounds(
  pilots: Iterable<{ list: number; rounds: readonly PilotRound[] }>
): ArchetypeRoundsPayload | null {
  const opponents: string[] = [];
  const opponentIndex = new Map<string, number>();
  const rounds: RoundRow[] = [];
  for (const pilot of pilots) {
    for (const round of pilot.rounds) {
      if (!round.opponent || isGenericArchetypeName(round.opponent)) {
        continue;
      }
      let opponent = opponentIndex.get(round.opponent);
      if (opponent === undefined) {
        opponent = opponents.push(round.opponent) - 1;
        opponentIndex.set(round.opponent, opponent);
      }
      rounds.push([pilot.list, opponent, ROUND_RESULTS.indexOf(round.result)]);
    }
  }
  return rounds.length > 0 ? { schemaVersion: ARCHETYPE_ROUNDS_SCHEMA_VERSION, opponents, rounds } : null;
}
