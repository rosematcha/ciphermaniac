/**
 * Draft's featured players, chosen by the live poller rather than on a
 * request: pricing a whole round 1 field (2,698 players at Stuttgart) is too
 * much work for a Workers Free request. Once round 1 is published and the
 * event's players file is in, the house's choice (shared/draft/sync
 * `chooseFeatured`) is written beside the rounds as `draft-featured.json`,
 * unless RK9's roster has featured players already (./draftRoster); the Draft
 * function reads it when it opens the player picks.
 * @module .github/scripts/lib/draftFeatured
 */

import { draftFeaturedKey, draftPlayersKey, readPlayers } from '../../../shared/draft/files.ts';
import { chooseFeatured, seatsOf } from '../../../shared/draft/sync.ts';
import { isRecord } from '../../../shared/data/validate.ts';
import { liveKeys } from '../../../shared/live/tick.ts';
import type { LiveEvent, LiveRound } from '../../../shared/live/types.ts';

export interface Store {
  read: <T>(key: string) => Promise<T | null>;
  write: (key: string, value: unknown) => Promise<void>;
}

/** True once the event's featured players are published, by this call or an earlier one; false while round 1 or the players file is missing. */
export async function publishFeatured(event: LiveEvent, store: Store): Promise<boolean> {
  const key = draftFeaturedKey(event.slug);
  if (await store.read(key)) {
    return true;
  }
  const [round, players] = await Promise.all([
    store.read<LiveRound>(liveKeys.round(event, 1)),
    store.read<unknown>(draftPlayersKey(event.slug))
  ]);
  const records = readPlayers(players);
  if (!isRecord(round) || !Array.isArray(round.matches) || !records) {
    return false;
  }
  await store.write(key, chooseFeatured(seatsOf(round), records));
  return true;
}
