/**
 * GET /api/draft/picks?player=<username>&season=<season>: one leaderboard
 * player's settled picks in the season, as a wallet, and their events' names,
 * newest first. Open picks are never answered, so no one can copy a pick
 * mid-event. Signed out or in, everyone sees the same.
 *
 * Shared through the colo's cache like the leaderboard, under the
 * settlements the browser has seen (`?at=`), since a settlement is the only
 * thing that changes it.
 */

import { jsonError, jsonResponse, PRIVATE } from '../../lib/api/responses.js';
import { readSettled } from '../../lib/draft/db.js';
import { type DraftContext, readyOf, shared } from '../../lib/draft/request.js';

const SHARED_SECONDS = 600;

export async function onRequestGet(context: DraftContext): Promise<Response> {
  const { request, env } = context;
  const ready = readyOf(env);
  const accounts = env.TOURNAMENT_DB;
  if (!ready || !accounts) {
    return jsonError('Draft is not available', 503);
  }
  const url = new URL(request.url);
  const player = (url.searchParams.get('player') ?? '').slice(0, 64);
  const season = (url.searchParams.get('season') ?? '').slice(0, 8);
  const key = new URL('/api/draft/picks', url.origin);
  key.search = new URLSearchParams({ player, season, at: (url.searchParams.get('at') ?? '').slice(0, 200) }).toString();
  const picks = await shared(context, key, SHARED_SECONDS, async () => {
    const user = await accounts.prepare('SELECT id FROM users WHERE handle = ?').bind(player).first<{ id: string }>();
    return { value: user ? await readSettled(ready.db, season, user.id) : null, keep: true };
  });
  return picks ? jsonResponse(picks, PRIVATE) : jsonError('No such player', 404);
}
