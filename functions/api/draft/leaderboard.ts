/**
 * GET /api/draft/leaderboard: the season's signed-in players by points (the
 * balance plus what's riding on open picks), the top `?limit=` (50, at most
 * 100), and the caller's own place when signed in. Players appear by their
 * username. Reading it first takes the house's step on the current event, so
 * the board includes everything settled so far. `?season=` reads another one.
 * Answers `{ season, players, top, mine }`: `players` counts every ranked
 * season, and `mine` carries the caller's username for their own row.
 */

import { jsonError, jsonResponse, PRIVATE } from '../../lib/api/responses.js';
import { readLeaders } from '../../lib/draft/db.js';
import { followEvent, scheduledEvent, seasonOf } from '../../lib/draft/house.js';
import { type DraftContext, readyOf, signedIn } from '../../lib/draft/request.js';
import type { D1Like } from '../../lib/types.js';

const LIMIT = 50;
const MOST = 100;

async function handles(db: D1Like | undefined, accounts: string[]): Promise<Map<string, string>> {
  if (!db || accounts.length === 0) {
    return new Map();
  }
  const { results } = await db
    .prepare('SELECT id, handle FROM users WHERE id IN (SELECT value FROM json_each(?))')
    .bind(JSON.stringify(accounts))
    .all<{ id: string; handle: string }>();
  return new Map(results.map(row => [row.id, row.handle]));
}

function limitOf(url: URL): number {
  const asked = Number(url.searchParams.get('limit') ?? LIMIT);
  return Number.isInteger(asked) && asked > 0 ? Math.min(MOST, asked) : LIMIT;
}

export async function onRequestGet({ request, env }: DraftContext): Promise<Response> {
  const ready = readyOf(env);
  if (!ready) {
    return jsonError('Draft is not available', 503);
  }
  const url = new URL(request.url);
  const now = Date.now();
  const event = await scheduledEvent(ready.bucket, now);
  if (event) {
    await followEvent(ready, event, now);
  }
  const season = url.searchParams.get('season') ?? seasonOf(event?.slug ?? '');
  const user = await signedIn(env, request);
  const { top, mine, players } = await readLeaders(ready.db, season, limitOf(url), user?.id ?? null);
  const names = await handles(
    env.TOURNAMENT_DB,
    top.map(row => row.account)
  );
  // Tied points share a place: each row's place is one more than the rows above it on more points.
  const rows = top.map(row => ({
    handle: names.get(row.account) ?? '',
    points: row.points,
    rank: 1 + top.filter(other => other.points > row.points).length
  }));
  const own = mine && user ? { handle: user.handle, points: mine.points, rank: mine.rank } : null;
  return jsonResponse({ season, players, top: rows, mine: own }, PRIVATE);
}
