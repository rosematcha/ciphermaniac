/** Draft's event state for tests: a regional before round 1 unless told otherwise. */

import type { EventState } from '../../../shared/draft/event';

export function eventState(overrides: Partial<EventState> = {}): EventState {
  return {
    slug: 'stuttgart-2027',
    name: 'Stuttgart Regional Championships',
    kind: 'regional',
    rk9Id: 'SG001-9JttihqdIjqHBR',
    firstDay: '2026-11-28',
    round: 0,
    complete: false,
    postedAt: 0,
    field: 0,
    finished: false,
    listed: false,
    ...overrides
  };
}

/** The replay's 512 players with a top 8: card picks price over 8 cut decks and 92 day 2 decks. */
export const REPLAY_EVENT = eventState({ field: 512, cut: { from: 14, size: 8 } });
