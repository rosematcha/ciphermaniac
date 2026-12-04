/**
 * POST /api/draft/open: opens a player's market before anyone has picked
 * them, for a local pick to quote from and settle on. The body names the
 * event and the market (`{finish}:{seat key}`); a signed-in pick opens its
 * market itself (./pick). Anyone can open one, but only for a player the
 * poller priced (shared/draft/sync `fieldMarket`), so an event holds at most
 * one market per player and finish, opened only while picks on it are open,
 * and none once the event holds `MOST_OPENED` markets this opened that no
 * server pick has landed on, settled or not, which leaves room for picks to
 * open theirs (house `MOST_MARKETS`).
 *
 * Answers `{ market }` as the server holds it, or 409 when it can't open.
 */

import { readJsonObject } from '../../lib/api/body.js';
import { jsonError, jsonResponse } from '../../lib/api/responses.js';
import { sameOrigin } from '../../lib/auth/env.js';
import { gate, type Market } from '../../../shared/draft/book.js';
import { isRecord } from '../../../shared/data/validate.js';
import { MOST_OPENED, openMarket, readEvent, type Stored } from '../../lib/draft/db.js';
import { fieldOpening, type Ready, step } from '../../lib/draft/house.js';
import { type DraftContext, readyOf } from '../../lib/draft/request.js';

const MAX_BODY_BYTES = 512;

/** The market as the server holds it, opened first if nobody has; undefined if it can't open, or can't take picks now. */
async function held(ready: Ready, stored: Stored, id: string, now: number): Promise<Market | undefined> {
  const { state, sync } = stored.row;
  const found = stored.markets.find(m => m.id === id);
  if (found) {
    return gate(state, found, now).open ? found : undefined;
  }
  const unpicked = stored.markets.filter(m => m.unpicked).length;
  const market = unpicked < MOST_OPENED ? await fieldOpening(ready, stored, id) : null;
  if (!market || !gate(state, market, now).open) {
    return undefined;
  }
  await openMarket(ready.db, state.slug, sync, market);
  // A step can land between the opening and this read, and close the market's picks.
  const read = await readEvent(ready.db, state.slug);
  const opened = read?.markets.find(m => m.id === id);
  return read && opened && gate(read.row.state, opened, now).open ? opened : undefined;
}

export async function onRequestPost({ request, env }: DraftContext): Promise<Response> {
  const ready = readyOf(env);
  if (!ready) {
    return jsonError('Draft is not available', 503);
  }
  if (!sameOrigin(request)) {
    return jsonError('Forbidden', 403);
  }
  const body = await readJsonObject(request, MAX_BODY_BYTES);
  const found = isRecord(body) && typeof body.event === 'string' ? await readEvent(ready.db, body.event) : null;
  if (!body || !found || typeof body.market !== 'string') {
    return jsonError('Not a market', 400);
  }
  const now = Date.now();
  const market = await held(ready, await step(ready, found, now), body.market, now);
  const options = { cacheControl: 'no-store', cors: false } as const;
  return market
    ? jsonResponse({ market }, options)
    : jsonResponse({ error: 'Market closed', reason: 'closed' }, { ...options, status: 409 });
}
