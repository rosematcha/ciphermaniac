/**
 * GET /api/draft/season: the season Draft is on and its event's published
 * market state, the same for everyone. Local seasons quote and settle from
 * it; reading it also takes the house's step (see lib/draft/house).
 *
 * `?event=<slug>` reads an event Draft followed earlier instead, so a local
 * season can settle picks on an event the schedule has moved past.
 *
 * Answers `{ season, event, upcoming, markets }`: `event` is the followed
 * event's state with its `markets`; `upcoming` is the scheduled event whose
 * picks aren't open yet. Both are null when nothing is scheduled.
 */

import { jsonError, jsonResponse } from '../../lib/api/responses.js';
import { readEvent, type Stored } from '../../lib/draft/db.js';
import { followEvent, scheduledEvent, seasonOf, step } from '../../lib/draft/house.js';
import { type DraftContext, readyOf } from '../../lib/draft/request.js';

const answer = (season: string, stored: Stored | null, upcoming: unknown) =>
  jsonResponse(
    { season, event: stored?.row.state ?? null, upcoming, markets: stored?.markets ?? [] },
    { cacheControl: 'no-store' }
  );

export async function onRequestGet({ request, env }: DraftContext): Promise<Response> {
  const ready = readyOf(env);
  if (!ready) {
    return jsonError('Draft is not available', 503);
  }
  const now = Date.now();
  const slug = new URL(request.url).searchParams.get('event');
  if (slug) {
    const stored = await readEvent(ready.db, slug);
    return stored ? answer(stored.row.season, await step(ready, stored, now), null) : jsonError('No such event', 404);
  }
  const event = await scheduledEvent(ready.bucket, now);
  const stored = event ? await followEvent(ready, event, now) : null;
  return answer(seasonOf(event?.slug ?? ''), stored, stored ? null : event);
}
