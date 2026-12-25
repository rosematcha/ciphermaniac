import type { Match, NormalizedEvent } from '../contracts';
import { archetypeKey } from '../archetypes/identity';

const PHASE_MULTIPLIERS: Readonly<Record<number, number>> = { 1: 1, 2: 1.75, 3: 3 };
/** Quality is tierBase + placementPercentileWeight * placement percentile, scaled by the phase multiplier. */
const QUALITY_MODEL = {
  tierBase: { topcut: 1, phase2: 0.7, other: 0.4 },
  placementPercentileWeight: 0.3
} as const;

const COUNTED_OUTCOMES = new Set(['decided', 'tie', 'double_loss']);
type SideResult = 'win' | 'loss' | 'tie' | 'double_loss';
export type MatchupWeighting = 'all' | 'qualityWeighted';

export interface MatchupPairRow {
  archetypeA: string;
  archetypeB: string;
  matches: number;
  weightedMatches: number;
  winsA: number;
  winsB: number;
  ties: number;
  doubleLosses: number;
  weightedWinsA: number;
  weightedWinsB: number;
  weightedTies: number;
}

export interface MatchupProfile {
  name: MatchupWeighting;
  byArchetypePair: MatchupPairRow[];
}

export interface MatchupProfilesBody {
  profiles: Record<MatchupWeighting, MatchupProfile>;
}

interface Pilot {
  archetype: string;
  quality: number;
}
interface Results {
  first: SideResult;
  second: SideResult;
}
type PairRows = Map<string, MatchupPairRow>;
interface MatchContext {
  match: Match;
  first: Pilot;
  second: Pilot;
  results: Results;
  labels: ReadonlyMap<string, string>;
}

function round(value: number, places: number): number {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function playerQuality(madePhase2: boolean, madeTopCut: boolean, placement: number | null, players: number): number {
  const tier = madeTopCut
    ? QUALITY_MODEL.tierBase.topcut
    : madePhase2
      ? QUALITY_MODEL.tierBase.phase2
      : QUALITY_MODEL.tierBase.other;
  const percentile =
    placement !== null && Number.isInteger(placement) && players > 0
      ? Math.max(0, Math.min(1, (players - placement + 1) / players))
      : 0;
  return tier + QUALITY_MODEL.placementPercentileWeight * percentile;
}

function buildPilots(event: NormalizedEvent): { pilots: Map<string, Pilot>; labels: Map<string, string> } {
  const players = event.meta.playerCount > 0 ? event.meta.playerCount : event.participants.length;
  const keys = new Map<string, string>();
  const labels = new Map<string, string>();
  for (const deck of event.decks) {
    const label = deck.archetype.displayName.trim();
    const key = label ? archetypeKey(label) : 'unknown';
    keys.set(deck.participantId, key);
    if (key !== 'unknown' && (labels.get(key) === undefined || label < labels.get(key)!)) {
      labels.set(key, label);
    }
  }
  const pilots = new Map<string, Pilot>();
  for (const participant of event.participants) {
    pilots.set(participant.participantId, {
      archetype: keys.get(participant.participantId) ?? 'unknown',
      quality: playerQuality(participant.flags.madePhase2, participant.flags.madeTopCut, participant.placement, players)
    });
  }
  return { pilots, labels };
}

function resultsFor(match: Match): Results {
  if (match.outcome === 'tie') {
    return { first: 'tie', second: 'tie' };
  }
  if (match.outcome === 'double_loss') {
    return { first: 'double_loss', second: 'double_loss' };
  }
  const firstWon = match.winnerParticipantId === match.participantIds[0];
  return firstWon ? { first: 'win', second: 'loss' } : { first: 'loss', second: 'win' };
}

function pairRow(archetypeA: string, archetypeB: string): MatchupPairRow {
  return {
    archetypeA,
    archetypeB,
    matches: 0,
    weightedMatches: 0,
    winsA: 0,
    winsB: 0,
    ties: 0,
    doubleLosses: 0,
    weightedWinsA: 0,
    weightedWinsB: 0,
    weightedTies: 0
  };
}

function addPairResult(
  pair: MatchupPairRow,
  outcome: Match['outcome'],
  leftResult: SideResult,
  weight: number
): MatchupPairRow {
  const next = { ...pair, matches: pair.matches + 1, weightedMatches: pair.weightedMatches + weight };
  if (outcome === 'tie') {
    return {
      ...next,
      ties: pair.ties + 1,
      winsA: pair.winsA + 0.5,
      winsB: pair.winsB + 0.5,
      weightedWinsA: pair.weightedWinsA + 0.5 * weight,
      weightedWinsB: pair.weightedWinsB + 0.5 * weight,
      weightedTies: pair.weightedTies + weight
    };
  }
  if (outcome === 'double_loss') {
    return { ...next, doubleLosses: pair.doubleLosses + 1 };
  }
  if (leftResult === 'win') {
    return { ...next, winsA: pair.winsA + 1, weightedWinsA: pair.weightedWinsA + weight };
  }
  return { ...next, winsB: pair.winsB + 1, weightedWinsB: pair.weightedWinsB + weight };
}

function accumulate(pairs: PairRows, context: MatchContext, weight: number): void {
  const { match, first, second, results, labels } = context;
  const [left, right] =
    first.archetype <= second.archetype ? [first.archetype, second.archetype] : [second.archetype, first.archetype];
  const leftResult = first.archetype === left ? results.first : results.second;
  const key = `${left}||${right}`;
  const pair = pairs.get(key) ?? pairRow(labels.get(left) ?? 'Unknown', labels.get(right) ?? 'Unknown');
  pairs.set(key, addPairResult(pair, match.outcome, leftResult, weight));
}

function pairOutput(pair: MatchupPairRow): MatchupPairRow {
  return {
    ...pair,
    weightedMatches: round(pair.weightedMatches, 6),
    weightedWinsA: round(pair.weightedWinsA, 6),
    weightedWinsB: round(pair.weightedWinsB, 6),
    weightedTies: round(pair.weightedTies, 6)
  };
}

function finalize(name: MatchupWeighting, pairs: PairRows): MatchupProfile {
  const byArchetypePair = [...pairs.values()]
    .map(pairOutput)
    .sort(
      (a, b) =>
        b.weightedMatches - a.weightedMatches ||
        compareText(a.archetypeA, b.archetypeA) ||
        compareText(a.archetypeB, b.archetypeB)
    );
  return { name, byArchetypePair };
}

function matchContext(
  match: Match,
  pilots: ReadonlyMap<string, Pilot>,
  labels: ReadonlyMap<string, string>
): MatchContext | null {
  if (match.participantIds.length !== 2 || !COUNTED_OUTCOMES.has(match.outcome)) {
    return null;
  }
  const first = pilots.get(match.participantIds[0]);
  const second = pilots.get(match.participantIds[1]);
  if (!first || !second || first.archetype === 'unknown' || second.archetype === 'unknown') {
    return null;
  }
  return { match, first, second, results: resultsFor(match), labels };
}

export function buildMatchupProfiles(event: NormalizedEvent): MatchupProfilesBody {
  const { pilots, labels } = buildPilots(event);
  const all: PairRows = new Map();
  const qualityWeighted: PairRows = new Map();
  for (const match of event.matches) {
    const context = matchContext(match, pilots, labels);
    if (!context) {
      continue;
    }
    accumulate(all, context, 1);
    const phase = PHASE_MULTIPLIERS[match.phase ?? 1] ?? 1;
    accumulate(qualityWeighted, context, (phase * (context.first.quality + context.second.quality)) / 2);
  }
  return {
    profiles: { all: finalize('all', all), qualityWeighted: finalize('qualityWeighted', qualityWeighted) }
  };
}
