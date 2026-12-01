/**
 * GET /api/draft/me: the signed-in account's season, its wallet and every
 * pick. Reading it settles whatever the account's open picks are waiting on,
 * past events included. `?season=` reads another season; the current one by
 * default. A first read starts the season at the opening balance.
 */

import { jsonError, jsonResponse, PRIVATE } from '../../lib/api/responses.js';
import { openEvents, readEvent, readWallet } from '../../lib/draft/db.js';
import { scheduledEvent, seasonOf, step } from '../../lib/draft/house.js';
import { type DraftContext, readyOf, signedIn } from '../../lib/draft/request.js';

/** Events settled a request; an account with picks open on more catches up over the next reads. */
const EVENTS_PER_READ = 3;

export async function onRequestGet({ request, env }: DraftContext): Promise<Response> {
  const ready = readyOf(env);
  if (!ready) {
    return jsonError('Draft is not available', 503);
  }
  const user = await signedIn(env, request);
  if (!user) {
    return jsonError('Please sign in again to continue.', 401);
  }
  const now = Date.now();
  const asked = new URL(request.url).searchParams.get('season');
  const season = asked ?? seasonOf((await scheduledEvent(ready.bucket, now))?.slug ?? '');
  for (const slug of (await openEvents(ready.db, season, user.id)).slice(0, EVENTS_PER_READ)) {
    const stored = await readEvent(ready.db, slug);
    if (stored) {
      await step(ready, stored, now);
    }
  }
  return jsonResponse({ wallet: await readWallet(ready.db, season, user.id) }, PRIVATE);
}
