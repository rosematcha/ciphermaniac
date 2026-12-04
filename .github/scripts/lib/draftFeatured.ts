/**
 * Draft's field, priced by the live poller rather than on a request: pricing
 * a whole field (2,698 players at Stuttgart) is too much work for a Workers
 * Free request. Each time a round is written, and once the event's players
 * file is in, every player it seats is priced as the house prices them
 * after it (shared/draft/sync `priceField`) and written beside the rounds as
 * `draft-featured.json`, which RK9's roster fills before round 1
 * (./draftRoster); a player's market opens from it on their first pick.
 * @module .github/scripts/lib/draftFeatured
 */

import { isRecord } from '../../../shared/data/validate.ts';
import { draftFeaturedKey, draftPlayersKey, readPlayers } from '../../../shared/draft/files.ts';
import { structureFor } from '../../../shared/draft/event.ts';
import { day2Seats, priceField, seatsOf } from '../../../shared/draft/sync.ts';
import { liveKeys } from '../../../shared/live/tick.ts';
import type { LiveEvent, LiveIndex, LiveRound, LiveSeat } from '../../../shared/live/types.ts';

export interface Store {
  read: <T>(key: string) => Promise<T | null>;
  write: (key: string, value: unknown) => Promise<void>;
}

const isRound = (value: unknown): value is LiveRound => isRecord(value) && Array.isArray(value.matches);

/** Round 1's field, which the house prices every round in (sync `nextState`), read once an event. */
const fields = new Map<string, number>();

async function fieldOf(event: LiveEvent, store: Store, latest: LiveRound, round: number): Promise<number> {
  const known = fields.get(event.slug);
  if (known) {
    return known;
  }
  const first = round === 1 ? latest : await store.read<unknown>(liveKeys.round(event, 1));
  const field = isRound(first) ? seatsOf(first).length : 0;
  if (field > 0) {
    fields.set(event.slug, field);
  }
  return field;
}

/** Who a day 2 player's cut is counted against, as the house counts them (sync `day2Seats`): day 2's first round adds those gone since. */
async function counted(event: LiveEvent, store: Store, latest: LiveRound, field: number): Promise<LiveSeat[]> {
  const { day1 } = structureFor(field || seatsOf(latest).length);
  const day2 = latest.round > day1 + 1 ? await store.read<unknown>(liveKeys.round(event, day1 + 1)) : latest;
  return latest.round > day1 ? day2Seats(latest, isRound(day2) ? day2 : undefined) : seatsOf(latest);
}

/** True once the field is priced after the latest round written; false while the round or the players file is missing. */
export async function publishField(event: LiveEvent, store: Store, now: number): Promise<boolean> {
  const key = draftFeaturedKey(event.slug);
  const [index, players, published] = await Promise.all([
    store.read<LiveIndex>(liveKeys.index(event)),
    store.read<unknown>(draftPlayersKey(event.slug)),
    store.read<unknown>(key)
  ]);
  const records = readPlayers(players);
  if (!index || !records) {
    return false;
  }
  const latest = await store.read<unknown>(liveKeys.round(event, index.round));
  if (!isRound(latest)) {
    return false;
  }
  const field = await fieldOf(event, store, latest, index.round);
  // The roster's last look stays, so a restarted poller doesn't look again.
  const look = isRecord(published) ? published.look : undefined;
  const seats = seatsOf(latest);
  const priced = priceField(seats, records, field || undefined, await counted(event, store, latest, field));
  await store.write(key, { ...priced, round: index.round, complete: index.complete === true, at: now, look });
  return true;
}
