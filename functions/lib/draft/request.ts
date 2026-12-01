/**
 * What every Draft endpoint checks first: the bindings it needs, and who is
 * signed in (from the accounts database's session lookup).
 * @module functions/lib/draft/request
 */

import { currentUser, type User } from '../auth/session.js';
import type { DraftEnv, Ready } from './house.js';

export interface DraftContext {
  request: Request;
  env: DraftEnv;
}

export function readyOf(env: DraftEnv): Ready | null {
  return env.LIVE_DB && env.REPORTS ? { db: env.LIVE_DB, bucket: env.REPORTS } : null;
}

export async function signedIn(env: DraftEnv, request: Request): Promise<User | null> {
  return env.TOURNAMENT_DB ? currentUser(env.TOURNAMENT_DB, request) : null;
}
