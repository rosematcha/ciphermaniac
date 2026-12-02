/**
 * How often each deck reaches day 2, the top 128 and the cut, from how it wins
 * online rather than how much it's played. Each deck's match record in the
 * online report (`winRateAggregate`) is shrunk toward the field's by
 * PRIOR_GAMES, so a deck with a few dozen games stays near the average. A
 * regional is then played out on paper: the points a deck's player takes over
 * the Swiss rounds before each finish, against a threshold set so an average
 * deck reaches it as often as the finish seats the field (day 2 is DAY2_SHARE
 * after round 9; the top 128 and the cut of 13 are 128 and 13 of a regional's
 * field after round 14). A deck's online conversion is its chance of reaching
 * the threshold over that share, so a deck winning 40% converts to day 2 at
 * about half the average and to the cut at a fraction of it.
 * @module .github/scripts/lib/draftPerformance
 */

import { DAY2_BY_KIND } from '../../../shared/draft/book';
import { DAY2_SHARE } from '../../../shared/draft/cards';
import { isRecord } from '../../../shared/data/validate';
import { LIST_TIERS, type ListTier } from '../../../shared/draft/event';

/** Games at the field's record added to each deck's, so a small sample converts near the average. */
const PRIOR_GAMES = 100;
const FIELD = DAY2_BY_KIND.regional / DAY2_SHARE;
/** Swiss rounds before each finish is decided, and the share of the field it seats. */
const FINISHES: Record<ListTier, { rounds: number; seats: number }> = {
  day2: { rounds: 9, seats: DAY2_SHARE },
  t128: { rounds: 14, seats: 128 / FIELD },
  cut: { rounds: 14, seats: 13 / FIELD }
};

export interface Odds {
  win: number;
  tie: number;
}

interface Played {
  key: string;
  wins: number;
  losses: number;
  ties: number;
}

/** Each deck's match record in an online report's archetype index, by key. */
export function onlineRecords(index: unknown, keyOf: (label: string) => string): Played[] {
  if (!Array.isArray(index)) {
    return [];
  }
  return index.flatMap((row: unknown) => {
    const record = isRecord(row) && isRecord(row.winRateAggregate) ? row.winRateAggregate : null;
    const counts = record ? [record.wins, record.losses, record.ties] : [];
    return isRecord(row) && typeof row.label === 'string' && counts.every(n => typeof n === 'number')
      ? [{ key: keyOf(row.label), wins: counts[0] as number, losses: counts[1] as number, ties: counts[2] as number }]
      : [];
  });
}

/** P(at least each point total) after `rounds` with these odds: index n is P(points >= n). */
function atLeast(odds: Odds, rounds: number): number[] {
  let dist = [1];
  for (let round = 0; round < rounds; round++) {
    const next = new Array<number>(dist.length + 3).fill(0);
    dist.forEach((p, points) => {
      next[points + 3] += p * odds.win;
      next[points + 1] += p * odds.tie;
      next[points] += p * (1 - odds.win - odds.tie);
    });
    dist = next;
  }
  const survive = [...dist];
  for (let n = survive.length - 2; n >= 0; n--) {
    survive[n] += survive[n + 1];
  }
  return [...survive, 0];
}

/** A deck's chance of reaching a finish over the share it seats, against the field's odds. */
export function reachRatio(deck: Odds, field: Odds, tier: ListTier): number {
  const { rounds, seats } = FINISHES[tier];
  const base = atLeast(field, rounds);
  const mine = atLeast(deck, rounds);
  // The highest total the field reaches at least as often as the finish seats (the odds only fall as it rises); the rest of the way, by the next.
  const line = base.filter(p => p >= seats).length - 1;
  const part = (seats - base[line + 1]) / (base[line] - base[line + 1]);
  return (mine[line + 1] + part * (mine[line] - mine[line + 1])) / seats;
}

/** Each deck's online conversion into each finish, in `keys` order and 1 for every other deck last; 1 without a record. */
export function onlineConversions(keys: readonly string[], played: readonly Played[]): Record<ListTier, number[]> {
  const games = (p: Played) => p.wins + p.losses + p.ties;
  const total = played.reduce((sum, p) => sum + games(p), 0);
  const field =
    total > 0
      ? {
          win: played.reduce((sum, p) => sum + p.wins, 0) / total,
          tie: played.reduce((sum, p) => sum + p.ties, 0) / total
        }
      : null;
  const odds = (p: Played): Odds => ({
    win: (p.wins + PRIOR_GAMES * field!.win) / (games(p) + PRIOR_GAMES),
    tie: (p.ties + PRIOR_GAMES * field!.tie) / (games(p) + PRIOR_GAMES)
  });
  const byKey = new Map(played.map(p => [p.key, p]));
  const into = (tier: ListTier) => [
    ...keys.map(key => {
      const p = byKey.get(key);
      return p && field ? reachRatio(odds(p), field, tier) : 1;
    }),
    1
  ];
  return Object.fromEntries(LIST_TIERS.map(tier => [tier, into(tier)])) as Record<ListTier, number[]>;
}
