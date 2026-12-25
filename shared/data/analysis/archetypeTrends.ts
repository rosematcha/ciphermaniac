import { isGenericArchetypeName } from '../../analysis/archetypeClassifier';
import type { PilotRound, RoundResult } from '../reports/archetypeRounds';

/** One opponent's aggregated record in a {@link buildMatchupMatrix} result. */
export interface MatchupRecord {
  opponent: string;
  wins: number;
  losses: number;
  ties: number;
  total: number;
  winRate: number;
}

/**
 * One raw match from a tournament's pairing sheet. `winner` is the Labs
 * convention: `0` = tie, `-1` = double loss, otherwise the winning player's
 * identifier (matched against {@link PairingMatch.player1}/`player2`).
 */
export interface PairingMatch {
  player1: string;
  player2?: string | null;
  winner: number | string;
}

/** A player's standing, carrying the deck (archetype) they registered. */
export interface Standing {
  player: string;
  deck?: { name?: string };
}

/** One tournament's pairing sheet plus the standings that name each player's deck. */
export interface PairingData {
  tournamentId?: string;
  pairings?: PairingMatch[];
  standings?: Standing[];
}

/**
 * Minimum games before a matchup is published. Matches the frontend's
 * WR_MIN_GAMES readout floor so a row never has to be backfilled from a
 * 3-0 record: below this, a win rate is a coin toss wearing a percent sign.
 */
export const MIN_MATCHUP_GAMES = 20;

/** A matchup record still being accumulated, before win rate is derived. */
interface MatchupTally {
  opponent: string;
  wins: number;
  losses: number;
  ties: number;
  total: number;
}

/** Which players brought which deck, from a tournament's standings. */
function playerDeckMap(standings: Standing[]): Map<string, string> {
  const playerDecks = new Map<string, string>();
  for (const standing of standings) {
    if (standing.player && standing.deck?.name) {
      playerDecks.set(standing.player, standing.deck.name);
    }
  }
  return playerDecks;
}

/**
 * The target archetype's result in one match, from the perspective of whichever
 * side it was on.
 *
 * `mirror` is its own outcome rather than a win or a loss: with the target on
 * both sides there is no directional signal, and attributing the win to
 * whoever happens to be `player1` would bias the rate by pairing order.
 */
type MatchResult = 'tie' | 'mirror' | 'win' | 'loss';

function resolveMatchResult(match: PairingMatch, isPlayer1Target: boolean, isPlayer2Target: boolean): MatchResult {
  if (match.winner === 0) {
    return 'tie';
  }
  if (isPlayer1Target && isPlayer2Target) {
    return 'mirror';
  }
  if (match.winner === -1) {
    // Double loss counts as a loss for both sides.
    return 'loss';
  }
  const targetWon =
    (isPlayer1Target && match.winner === match.player1) || (isPlayer2Target && match.winner === match.player2);
  return targetWon ? 'win' : 'loss';
}

/**
 * Credit one pairing to the running tallies, if it involves the target
 * archetype and both decks are identifiable. Byes (no player2) and matches
 * between two other archetypes are skipped.
 */
function creditMatch(
  matchups: Map<string, MatchupTally>,
  targetArchetype: string,
  match: PairingMatch,
  playerDecks: Map<string, string>
): void {
  if (!match.player2) {
    return;
  }
  const deck1 = playerDecks.get(match.player1);
  const deck2 = playerDecks.get(match.player2);
  if (!deck1 || !deck2) {
    return;
  }

  const isPlayer1Target = deck1 === targetArchetype;
  const isPlayer2Target = deck2 === targetArchetype;
  if (!isPlayer1Target && !isPlayer2Target) {
    return;
  }

  // Mirrors keep their self-keyed entry — the frontend derives its "(mirror)"
  // row and match count from it — but are recorded symmetrically below.
  const opponentArchetype = isPlayer1Target ? deck2 : deck1;
  // "Other" / "Unknown" is a bucket, not a deck: a 62% record against it says
  // nothing a reader can act on.
  if (isGenericArchetypeName(opponentArchetype)) {
    return;
  }
  if (!matchups.has(opponentArchetype)) {
    matchups.set(opponentArchetype, { opponent: opponentArchetype, wins: 0, losses: 0, ties: 0, total: 0 });
  }

  const tally = matchups.get(opponentArchetype)!;
  tally.total += 1;
  const result = resolveMatchResult(match, isPlayer1Target, isPlayer2Target);
  if (result === 'tie') {
    tally.ties += 1;
  } else if (result === 'win') {
    tally.wins += 1;
  } else if (result === 'loss') {
    tally.losses += 1;
  }
  // 'mirror' adds only to `total`; wins/losses are split evenly at finalize.
}

/**
 * Turn a tally into its published record. A mirror's decisive games are split
 * evenly so the record does not depend on pairing order, and its win rate is
 * definitionally 50.
 */
function finalizeMatchup(tally: MatchupTally, isMirror: boolean): MatchupRecord {
  if (!isMirror) {
    return {
      opponent: tally.opponent,
      wins: tally.wins,
      losses: tally.losses,
      ties: tally.ties,
      total: tally.total,
      // Percentage (0-100), not a decimal.
      winRate: tally.total > 0 ? Math.round((tally.wins / tally.total) * 1000) / 10 : 0
    };
  }
  const decisive = tally.total - tally.ties;
  const wins = Math.floor(decisive / 2);
  return {
    opponent: tally.opponent,
    wins,
    losses: decisive - wins,
    ties: tally.ties,
    total: tally.total,
    winRate: 50
  };
}

/** One side's result in a pairing (0 is a tie, -1 a double loss); null while unreported. */
function sideResult(match: PairingMatch, me: string, opponent: string): RoundResult | null {
  const winner = String(match.winner);
  if (winner === '0' || winner === '-1') {
    return winner === '0' ? 'tie' : 'double_loss';
  }
  if (winner === me || winner === opponent) {
    return winner === me ? 'win' : 'loss';
  }
  return null;
}

/**
 * Every pilot's rounds across the pairing sheets, from their own side, keyed
 * `${tournamentId}\u0000${player}`. Byes and unreported rounds are left out.
 * An opponent's deck is its classified archetype when `archetypeOf` knows the
 * pilot, else the name its standing gives.
 * @param allPairings - Per-tournament pairing sheets with the standings that name each deck
 * @param archetypeOf - Classified archetypes, keyed like the result
 * @returns Rounds per pilot
 */
export function pairingRounds(
  allPairings: readonly PairingData[],
  archetypeOf: ReadonlyMap<string, string> = new Map()
): Map<string, PilotRound[]> {
  const out = new Map<string, PilotRound[]>();
  const add = (key: string, round: PilotRound) => out.set(key, [...(out.get(key) ?? []), round]);
  for (const { tournamentId, pairings, standings } of allPairings) {
    const decks = playerDeckMap(standings ?? []);
    const deckOf = (player: string) => archetypeOf.get(`${tournamentId}\u0000${player}`) ?? decks.get(player) ?? null;
    for (const match of pairings ?? []) {
      const sides = match.player1 && match.player2 ? [match.player1, match.player2] : [];
      sides.forEach((me, i) => {
        const result = sideResult(match, me, sides[1 - i]);
        if (result) {
          add(`${tournamentId}\u0000${me}`, { opponent: deckOf(sides[1 - i]), result });
        }
      });
    }
  }
  return out;
}

/**
 * Build a matchup matrix for one archetype from a set of tournaments' pairing
 * sheets, keyed by opponent archetype. Opponents seen fewer than
 * {@link MIN_MATCHUP_GAMES} times are dropped as statistically meaningless.
 * @param targetArchetype - The archetype we are generating trends for
 * @param allPairings - Per-tournament pairing sheets with the standings that name each deck
 * @param minGames - Games an opponent needs before its record is published
 * @returns Matchup records keyed by opponent archetype
 */
export function buildMatchupMatrix(
  targetArchetype: string,
  allPairings: PairingData[],
  minGames: number = MIN_MATCHUP_GAMES
): Record<string, MatchupRecord> {
  if (!allPairings || !allPairings.length) {
    return {};
  }

  const matchups = new Map<string, MatchupTally>();
  for (const { pairings, standings } of allPairings) {
    if (!pairings || !standings) {
      continue;
    }
    const playerDecks = playerDeckMap(standings);
    for (const match of pairings) {
      creditMatch(matchups, targetArchetype, match, playerDecks);
    }
  }

  const result: Record<string, MatchupRecord> = {};
  for (const [opponent, tally] of matchups.entries()) {
    if (tally.total >= minGames) {
      result[opponent] = finalizeMatchup(tally, opponent === targetArchetype);
    }
  }
  return result;
}
