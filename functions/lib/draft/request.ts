/**
 * What every Draft endpoint checks first: the bindings it needs, and who is
 * signed in (from the accounts database's session lookup). And the colo's
 * shared cache, which public answers are kept in for a few seconds.
 * @module functions/lib/draft/request
 */

import { PRIVATE } from '../api/responses.js';
import { currentUser, type User } from '../auth/session.js';
import type { DraftEnv, Ready } from './house.js';

export interface DraftContext {
  request: Request;
  env: DraftEnv;
  waitUntil?: (promise: Promise<unknown>) => void;
}

export function readyOf(env: DraftEnv): Ready | null {
  return env.LIVE_DB && env.REPORTS ? { db: env.LIVE_DB, bucket: env.REPORTS } : null;
}

export async function signedIn(env: DraftEnv, request: Request): Promise<User | null> {
  return env.TOURNAMENT_DB ? currentUser(env.TOURNAMENT_DB, request) : null;
}

/** Answers a wallet already written as JSON (`walletJson`), and the market beside it if there is one. */
export function walletResponse(wallet: string, market?: unknown): Response {
  const rest = market === undefined ? '' : `,"market":${JSON.stringify(market)}`;
  return new Response(`{"wallet":${wallet}${rest}}`, {
    headers: { 'Content-Type': 'application/json', 'Cache-Control': PRIVATE.cacheControl }
  });
}

/**
 * A public answer, the same for everyone, shared through the colo's cache for
 * `seconds`: `make` runs only when the cache has none, and what it says not
 * to keep is answered without being stored. Off Cloudflare it always runs.
 */
export async function shared(
  context: DraftContext,
  key: URL,
  seconds: number,
  make: () => Promise<{ value: unknown; keep: boolean }>
): Promise<unknown> {
  if (typeof caches === 'undefined') {
    return (await make()).value;
  }
  const cache = caches.default;
  const hit = await cache.match(key.toString()).catch(() => undefined);
  if (hit) {
    return hit.json();
  }
  const { value, keep } = await make();
  if (keep) {
    const headers = { 'Content-Type': 'application/json', 'Cache-Control': `public, max-age=${seconds}` };
    const put = cache.put(key.toString(), new Response(JSON.stringify(value), { headers })).catch(() => undefined);
    if (context.waitUntil) {
      context.waitUntil(put);
    } else {
      await put;
    }
  }
  return value;
}
