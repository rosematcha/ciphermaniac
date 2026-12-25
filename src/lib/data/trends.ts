/**
 * Cron-built trend reports: the daily online timeline per archetype, and the
 * majors movers payload.
 * @module src/lib/data/trends
 */

import { dataClient } from './client';
import type { MajorsTrendsPayload } from '../majorsTrends';
import type { WeeklyReport } from '../../../shared/onlineMeta/types';
import { isRecord } from '../../../shared/data/validate';

export type {
  WeeklyArchetype,
  WeeklyDeck,
  WeeklyDeckCard,
  WeeklyMover,
  WeeklyReport
} from '../../../shared/onlineMeta/types';

const { fetchJsonOptional } = dataClient;

export interface TrendTimelinePoint {
  /** YYYY-MM-DD */
  date: string;
  /** Decks of this archetype on this day */
  decks: number;
  /** Total decks across all archetypes on this day */
  totalDecks: number;
  /** Share as a percentage 0..100 (= decks / totalDecks * 100) */
  share: number;
}

interface TrendSeries {
  /** Archetype slug, matches archetypes/index.json `name` */
  base: string;
  /** Human-readable name */
  displayName: string;
  totalDecks: number;
  appearances: number;
  avgShare: number;
  /** Daily timeline, ascending date order */
  timeline: TrendTimelinePoint[];
}

export interface OnlineTrendsPayload {
  trendReport: {
    generatedAt: string;
    windowStart: string;
    windowEnd: string;
    deckTotal: number;
    tournamentCount: number;
    archetypeCount: number;
    series: TrendSeries[];
  };
  /**
   * This week against last: archetype shares with a daily series, per-deck
   * added and cut cards, and attributed card movers.
   */
  weekly?: WeeklyReport;
}

/**
 * Reads the trends file produced by the online-meta cron.
 * Lives at `reports/Trends - Last 30 Days/trends.json`.
 *
 * Contains 30 daily timeline points per archetype plus the weekly report.
 * Returns null if the file isn't there yet.
 */
const TRENDS_FOLDER = 'Trends - Last 30 Days';
export function fetchOnlineTrendReport(): Promise<OnlineTrendsPayload | null> {
  return fetchJsonOptional<OnlineTrendsPayload>(`/reports/${encodeURIComponent(TRENDS_FOLDER)}/trends.json`);
}

/**
 * Only this week's report from the trends file, for pages that don't need the
 * daily series. Null when the file is missing or has no usable weekly report.
 */
export async function fetchOnlineWeeklyReport(): Promise<WeeklyReport | null> {
  const raw = await fetchJsonOptional<unknown>(`/reports/${encodeURIComponent(TRENDS_FOLDER)}/trends.json`).catch(
    () => null
  );
  const weekly = isRecord(raw) ? raw.weekly : null;
  const movers = isRecord(weekly) ? weekly.movers : null;
  const usable =
    isRecord(weekly) &&
    Array.isArray(weekly.archetypes) &&
    isRecord(movers) &&
    Array.isArray(movers.rising) &&
    Array.isArray(movers.falling);
  return usable ? (weekly as unknown as WeeklyReport) : null;
}

/**
 * Reads the majors-trends file produced by the pipeline
 * (`.github/scripts/run-majors-trends.ts`), stored at `reports/majors-trends.json`.
 *
 * Carries the precomputed archetype-share timeline + card movers for the last
 * 3 / 5 / 10 major events — the same result the page used to compute in the
 * browser from up to ten full `master.json` files (~5 MB). Set/number in the
 * mover rows are already canonicalized at build time, so no read-time merge is
 * needed here. Returns null (404) until the pipeline has run, so callers fall
 * back to the client-side computation.
 */
export function fetchMajorsTrendReport(): Promise<MajorsTrendsPayload | null> {
  return fetchJsonOptional<MajorsTrendsPayload>('/reports/majors-trends.json');
}
