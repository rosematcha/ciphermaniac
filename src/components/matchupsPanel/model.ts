/**
 * MatchupsPanel's presentation logic: how a win rate, share and change are
 * worded and toned, and how the table sorts. The matchup math lives in
 * `src/lib/matchups`.
 * @module src/components/matchupsPanel/model
 */

import { pointsWinRate, shrunkWinRate } from '../../lib/matchups';
import { differenceInterval, type DifferenceRange, type WilsonRange, WR_MIN_GAMES } from '../../lib/confidence';

/** The table's sortable columns. */
export type SortKey = 'share' | 'winRate';

export interface SortState {
  key: SortKey;
  descending: boolean;
}

/** Win rate as a whole percent; an em dash when there is nothing to show. */
export function formatWinRate(n: number | null): string {
  return n === null || !Number.isFinite(n) ? '—' : `${Math.round(n)}%`;
}

/** Field share as a whole percent, "<1%" below one. Empty string when unknown. */
export function formatShare(n: number | null): string {
  if (n === null || !Number.isFinite(n)) {
    return '';
  }
  return n > 0 && n < 1 ? '<1%' : `${Math.round(n)}%`;
}

/** Signed win-rate delta in whole percentage points, for the vs all column. */
export function formatDeltaPp(n: number | null): string {
  if (n === null || !Number.isFinite(n)) {
    return '—';
  }
  const whole = Math.round(n);
  return `${whole > 0 ? '+' : ''}${whole}pp`;
}

function signedWhole(n: number): string {
  const rounded = Math.round(n);
  return `${rounded > 0 ? '+' : ''}${rounded}`;
}

/** Compact 95% range text for a win rate. */
export function formatRange(range: Pick<WilsonRange, 'low' | 'high'> | null): string {
  return range ? `${Math.round(range.low)}–${Math.round(range.high)}%` : '—';
}

/** Signed interval text for a difference in percentage points. */
export function formatDeltaRange(range: DifferenceRange | null): string {
  return range ? `${signedWhole(range.low)} to ${signedWhole(range.high)}` : '—';
}

/** Half-width suffix used beside aggregate rates. */
export function formatPlusMinus(range: Pick<WilsonRange, 'low' | 'high'> | null): string {
  return range ? `±${Math.round((range.high - range.low) / 2)}` : '';
}

/** Tone a vs all change only when its interval does not cross zero. */
export function deltaToneClass(delta: number | null, range: DifferenceRange | null): string {
  return range?.excludesZero ? toneClass(delta === null ? null : 50 + delta) : 'mu-flat';
}

/**
 * Per-row tone, keyed off the exact 50% center rather than the overview's
 * 48-52 band: above 50 reads favored, below reads unfavored, 50 is neutral.
 *
 * This is the redundant, non-colour encoding of the gauge fill's hue — the
 * class is what a screen reader and a colourblind reader get, so it must not
 * silently disagree with the bar.
 * @param wr - Win rate percentage, or null
 * @returns The tone class
 */
export function toneClass(wr: number | null): string {
  if (wr === null || !Number.isFinite(wr) || Math.abs(wr - 50) < 0.5) {
    return 'mu-flat';
  }
  return wr > 50 ? 'mu-pos' : 'mu-neg';
}

/** Tone a win rate only when its 95% range stays on one side of 50%, as a vs all change is toned. */
export function rateToneClass(wr: number | null, range: Pick<WilsonRange, 'low' | 'high'> | null): string {
  return range && (range.low > 50 || range.high < 50) ? toneClass(wr) : 'mu-flat';
}

/** What a row needs to be sorted. */
interface Sortable {
  prevalence: number | null;
  winRate: number;
  matches: number;
}

// Shrinks the shown rate, which a quality-weighted profile computes from more than the record.
function sortValue(row: Sortable, key: SortKey): number | null {
  if (key === 'share') {
    return row.prevalence;
  }
  return shrunkWinRate((row.winRate / 100) * row.matches, 0, row.matches);
}

/**
 * Order rows by a column, unknowns last either way, then by games played.
 * Win rate sorts on the sample-adjusted rate so a 2-0 row can't top a proven one.
 * @param rows - The rows to order
 * @param sort - The column and direction
 * @returns A new sorted array
 */
export function sortRows<T extends Sortable>(rows: readonly T[], sort: SortState): T[] {
  const sign = sort.descending ? -1 : 1;
  return [...rows].sort((a, b) => {
    const x = sortValue(a, sort.key);
    const y = sortValue(b, sort.key);
    if (x === null || y === null) {
      return x === y ? b.matches - a.matches : x === null ? 1 : -1;
    }
    return sign * (x - y) || b.matches - a.matches;
  });
}

interface Record {
  wins: number;
  ties: number;
  matches: number;
}

/**
 * A filtered row's change from every round. Its interval is the gap to the
 * rounds the filter left out, scaled by their share, since the change from all
 * is that gap times the share: the two agree on whether it's chance. Either
 * side under {@link WR_MIN_GAMES} gets no interval, as a normal interval
 * reads a 2-0 as certain.
 */
export function changeFrom(kept: Record, all: Record): { delta: number; interval: DifferenceRange | null } {
  const rest = { wins: all.wins - kept.wins, ties: all.ties - kept.ties, total: all.matches - kept.matches };
  const enough = kept.matches >= WR_MIN_GAMES && rest.total >= WR_MIN_GAMES;
  const gap = enough ? differenceInterval({ wins: kept.wins, ties: kept.ties, total: kept.matches }, rest) : null;
  const share = rest.total / all.matches;
  return {
    delta: pointsWinRate(kept.wins, kept.ties, kept.matches) - pointsWinRate(all.wins, all.ties, all.matches),
    interval: gap && { ...gap, low: gap.low * share, high: gap.high * share }
  };
}
