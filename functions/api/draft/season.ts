/**
 * GET /api/draft/season: the season Draft is on and its event's published
 * market state, the same for everyone. Local seasons quote and settle from
 * it; reading it also takes the house's step (see lib/draft/house).
 *
 * `?event=<slug>` reads an event Draft followed earlier instead, so a local
 * season can settle picks on an event the schedule has moved past.
 *
 * Answers `{ season, event, upcoming, markets, more }`: `event` is the
 * followed event's state with its `markets`; `upcoming` is the scheduled
 * event whose picks aren't open yet. Both are null when nothing is scheduled.
 * `more` holds the same for the board's other events, on a weekend with more
 * than one (shared/draft/board); the first event's markets carry the board's.
 *
 * Each colo shares one answer for half a minute, under the live index version
 * the browser read (`?v=`), so a browser that saw the index move never gets
 * the board from before it. A board still paying picks isn't shared.
 */

import type { LiveEvent } from '../../../shared/live/types.js';
import { jsonError, jsonResponse } from '../../lib/api/responses.js';
import { readEvent, type Stored } from '../../lib/draft/db.js';
import { followBoard, type Ready, scheduledBoard, seasonOf, step } from '../../lib/draft/house.js';
import { type DraftContext, readyOf, shared } from '../../lib/draft/request.js';

/** How long a colo shares one read; a browser asks again when the live index moves, which `v` names. */
const SHARED_SECONDS = 30;

/** One event's part of the answer: its state and markets once followed, or the scheduled event before. */
const part = (stored: Stored | null, event: LiveEvent | null = null) => ({
  event: stored?.row.state ?? null,
  upcoming: stored ? null : event,
  markets: stored?.markets ?? []
});

type Part = ReturnType<typeof part>;

const answer = (season: string, parts: Part[]) => ({ season, ...(parts[0] ?? part(null)), more: parts.slice(1) });

/** The board, or the one event asked for; null for an event Draft never followed. */
async function read(ready: Ready, slug: string | null): Promise<ReturnType<typeof answer> | null> {
  const now = Date.now();
  if (slug) {
    const stored = await readEvent(ready.db, slug);
    return stored ? answer(stored.row.season, [part(await step(ready, stored, now))]) : null;
  }
  const board = await scheduledBoard(ready.bucket, now);
  const stored = await followBoard(ready, board, now);
  return answer(
    seasonOf(board[0]?.slug ?? ''),
    board.map((event, i) => part(stored[i], event))
  );
}

/** What the cache keeps an answer under: the event asked for and the index version the browser read, nothing else. */
function keyOf(url: URL): URL {
  const key = new URL('/api/draft/season', url.origin);
  for (const name of ['event', 'v']) {
    const value = url.searchParams.get(name);
    if (value) {
      key.searchParams.set(name, value.slice(0, 200));
    }
  }
  return key;
}

/** Kept unless a part is still paying picks, so the next read carries the payout on. */
const keep = (value: ReturnType<typeof answer> | null) =>
  value !== null && ![value, ...value.more].some(p => p.event?.settling);

export async function onRequestGet(context: DraftContext): Promise<Response> {
  const ready = readyOf(context.env);
  if (!ready) {
    return jsonError('Draft is not available', 503);
  }
  const url = new URL(context.request.url);
  const body = await shared(context, keyOf(url), SHARED_SECONDS, async () => {
    const value = await read(ready, url.searchParams.get('event'));
    return { value, keep: keep(value) };
  });
  return body ? jsonResponse(body, { cacheControl: 'no-store' }) : jsonError('No such event', 404);
}
