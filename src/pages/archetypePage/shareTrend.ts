/**
 * Which way an archetype's meta share moved across the online trend window,
 * for the arrow beside its share in the archetype hero.
 * @module src/pages/archetypePage/shareTrend
 */

/** A move of this many percentage points or less, at the tenths shown, reads as steady. */
const STEADY_PP = 0.2;

export interface ShareTrend {
  dir: 'up' | 'down' | 'steady';
  arrow: string;
  /** The old share, in words, for the arrow's tooltip. */
  tip: string;
}

/** The trend from a share timeline (percentages, oldest first); null with fewer than two points. */
export function shareTrend(shares: readonly number[]): ShareTrend | null {
  if (shares.length < 2) {
    return null;
  }
  const was = shares[0];
  const now = shares[shares.length - 1];
  const delta = Math.round((now - was) * 10) / 10;
  // Both ends come from the timeline: the hero's share is the report's, which
  // can differ from the timeline's last day.
  const span = `${was.toFixed(1)}% to ${now.toFixed(1)}% over 30 days`;
  if (Math.abs(delta) <= STEADY_PP) {
    return { dir: 'steady', arrow: '→', tip: `Steady, ${span}` };
  }
  return delta > 0
    ? { dir: 'up', arrow: '↑', tip: `Up from ${span}` }
    : { dir: 'down', arrow: '↓', tip: `Down from ${span}` };
}
