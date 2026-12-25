import { deriveArchetypeGrouping } from '../data/archetypes/build';
import { isGenericArchetypeName } from '../analysis/archetypeClassifier.js';
import type { BuildTrendReportOptions, TrendDeckInput, TrendReportResult, TrendTournamentInput } from './types';

const DEFAULT_MIN_TREND_APPEARANCES = 3;

interface ArchetypeTally {
  base: string;
  displayName: string;
  totalDecks: number;
  events: Set<string>;
  byDay: Map<string, number>;
}

/** Counts decks per day, and per archetype and day. Every tournament's day is present, even at zero. */
function tallyDecks(decks: TrendDeckInput[], tournaments: TrendTournamentInput[]) {
  const dayOf = new Map(tournaments.map(({ id, date }) => [id, date?.split('T')[0] || 'unknown']));
  const dayTotals = new Map([...new Set(dayOf.values())].sort().map(day => [day, 0]));
  const archetypes = new Map<string, ArchetypeTally>();
  for (const { tournamentId = '', archetype } of decks) {
    const day = dayOf.get(tournamentId);
    if (!day) {
      continue;
    }
    const displayName = archetype || 'Unknown';
    // This producer requires a lowercase `unknown` fallback.
    const { base } = deriveArchetypeGrouping(displayName, 'lower', 'unknown');
    const tally = archetypes.get(base) ?? { base, displayName, totalDecks: 0, events: new Set(), byDay: new Map() };
    tally.totalDecks += 1;
    tally.events.add(tournamentId);
    tally.byDay.set(day, (tally.byDay.get(day) ?? 0) + 1);
    archetypes.set(base, tally);
    dayTotals.set(day, dayTotals.get(day)! + 1);
  }
  return { dayTotals, archetypes: [...archetypes.values()] };
}

export function buildTrendReport(
  decks: TrendDeckInput[],
  tournaments: TrendTournamentInput[],
  options: BuildTrendReportOptions = {}
): TrendReportResult {
  const { windowStart, minAppearances = DEFAULT_MIN_TREND_APPEARANCES, minDayDecks = 0 } = options;
  const now = options.now ? new Date(options.now) : new Date();
  const { dayTotals, archetypes } = tallyDecks(decks, tournaments);
  const allDecks = [...dayTotals.values()].reduce((sum, total) => sum + total, 0);
  // Days under the floor are dropped from every timeline at once so the chart never plots them.
  const days = [...dayTotals].filter(([, total]) => total >= minDayDecks);

  const series = archetypes
    // "Other" / "Unknown" is a bucket, not a deck; it has no page and no trend.
    .filter(({ displayName, events }) => !isGenericArchetypeName(displayName) && events.size >= minAppearances)
    .map(({ base, displayName, totalDecks, events, byDay }) => ({
      base,
      displayName,
      totalDecks,
      appearances: events.size,
      avgShare: Math.round((totalDecks / allDecks) * 100 * 10) / 10,
      timeline: days.map(([date, total]) => {
        const count = byDay.get(date) ?? 0;
        return {
          date,
          decks: count,
          totalDecks: total,
          share: total ? Math.round((count / total) * 10000) / 100 : 0
        };
      })
    }))
    .sort((first, second) => second.totalDecks - first.totalDecks || second.avgShare - first.avgShare);

  return {
    generatedAt: now.toISOString(),
    windowStart: windowStart ? new Date(windowStart).toISOString() : null,
    windowEnd: new Date(options.windowEnd ?? now).toISOString(),
    deckTotal: decks.length,
    tournamentCount: tournaments.length,
    minAppearances,
    archetypeCount: series.length,
    series
  };
}
