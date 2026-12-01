/**
 * GET /api/draft/leaderboard: every signed-in season by points (the balance
 * plus what's riding on open picks), with each one's net on the board Draft
 * is on (between weekends, the latest one played, until the next opens), and
 * the caller's own place when signed in. Players appear by their
 * username. Reading it first takes the house's step on the current board,
 * and on a few of the season's earlier events with picks still open, so the
 * ranks include everything settled so far, lists that came late included.
 * `?season=` reads another one.
 * Answers `{ season, players, top, weekend, mine }`: `players` counts every
 * ranked season, `top` lists them all, `weekend` names the board's events
 * and whether they're done, the final over and the lists in, null before its
 * first pick, and `mine` carries
 * the caller's username for their own row.
 *
 * Points move only when picks settle, so each colo shares the ranks for ten
 * minutes under the settlements the browser has seen (`?at=`): a browser
 * that saw one never gets the ranks from before it. Only `mine` is read for
 * every caller.
 */

import { jsonError, jsonResponse, PRIVATE } from '../../lib/api/responses.js';
import { places } from '../../../shared/draft/board.js';
import type { EventState } from '../../../shared/draft/event.js';
import { listsWanted } from '../../../shared/draft/sync.js';
import { latestBoard, readLeaders, readPlace, type Stored } from '../../lib/draft/db.js';
import { catchUp, followBoard, type Ready, scheduledBoard, seasonOf } from '../../lib/draft/house.js';
import { weekendOf } from '../../../shared/live/draftDay.js';
import { type DraftContext, readyOf, shared, signedIn } from '../../lib/draft/request.js';
import type { D1Like } from '../../lib/types.js';

/** How long a colo shares one read of the ranks; within it, only a new player's first pick can change them. */
const SHARED_SECONDS = 600;

interface Board {
  season: string;
  players: number;
  top: { handle: string; points: number; rank: number; week: number | null }[];
  weekend: { slugs: string[]; done: boolean } | null;
}

async function handles(db: D1Like | undefined, accounts: string[]): Promise<Map<string, string>> {
  if (!db || accounts.length === 0) {
    return new Map();
  }
  const { results } = await db
    // The list leads, so each name is one primary-key lookup.
    .prepare('SELECT u.id, u.handle FROM json_each(?) j CROSS JOIN users u ON u.id = j.value')
    .bind(JSON.stringify(accounts))
    .all<{ id: string; handle: string }>();
  return new Map(results.map(row => [row.id, row.handle]));
}

/** The board the weekend column nets: the one Draft is on once it opens, else the season's latest played one. */
async function weekendBoard(ready: Ready, season: string, followed: (Stored | null)[]): Promise<EventState[]> {
  const open = followed.flatMap(stored => (stored ? [stored.row.state] : []));
  return open.length > 0 ? open : latestBoard(ready.db, season);
}

/** An event whose picks have all settled: the final over and, where it carries the board's picks, its lists in. */
const done = (event: EventState) => event.finished && !listsWanted(event);

/** The ranks everyone sees, after stepping the board and catching up the season's earlier events. */
async function rank(ready: Ready, accounts: D1Like | undefined, asked: string | null): Promise<Board> {
  const now = Date.now();
  const board = await scheduledBoard(ready.bucket, now);
  const followed = await followBoard(ready, board, now);
  const current = seasonOf(board[0]?.slug ?? '');
  const season = asked ?? current;
  await catchUp(ready, season, board, now);
  const events = season === current ? await weekendBoard(ready, season, followed) : [];
  const ranked = await readLeaders(ready.db, season, events.length > 0 ? weekendOf(events[0]) : null);
  const names = await handles(
    accounts,
    ranked.map(row => row.account)
  );
  const placed = places(ranked.map(row => row.points));
  const top = ranked.map((row, i) => ({
    handle: names.get(row.account) ?? '',
    points: row.points,
    rank: placed[i],
    week: row.week
  }));
  const over = events.length > 0 && events.every(done);
  const weekend = ranked.some(row => row.week !== null) ? { slugs: events.map(e => e.slug), done: over } : null;
  return { season, players: ranked.length, top, weekend };
}

export async function onRequestGet(context: DraftContext): Promise<Response> {
  const { request, env } = context;
  const ready = readyOf(env);
  if (!ready) {
    return jsonError('Draft is not available', 503);
  }
  const url = new URL(request.url);
  const asked = url.searchParams.get('season');
  const key = new URL('/api/draft/leaderboard', url.origin);
  key.search = new URLSearchParams({
    season: asked ?? '',
    at: (url.searchParams.get('at') ?? '').slice(0, 200)
  }).toString();
  const board = (await shared(context, key, SHARED_SECONDS, async () => ({
    value: await rank(ready, env.TOURNAMENT_DB, asked),
    keep: true
  }))) as Board;
  const user = await signedIn(env, request);
  const place = user ? await readPlace(ready.db, board.season, user.id) : null;
  const mine = place && user ? { handle: user.handle, ...place } : null;
  return jsonResponse({ ...board, mine }, PRIVATE);
}
