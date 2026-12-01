// Copied from ciphermaniac-events functions/lib/auth/env.ts at 4daa14fc613b4da5117d1b59a2d4638c743e79bf; trimmed to what sign-in uses.
/** What every account function needs from its environment. */

import type { D1Like } from '../types.js';
import type { AuthEnv } from './oauth.js';

export interface TournamentEnv extends AuthEnv {
  /** The accounts database the events site owns, shared by both sites. */
  TOURNAMENT_DB?: D1Like;
}

export interface Context<Params extends string = never> {
  request: Request;
  env: TournamentEnv;
  params: { [key in Params]: string | string[] };
}

/** A route parameter as one string; Pages hands catch-alls over as arrays. */
export function param(value: string | string[] | undefined): string {
  return Array.isArray(value) ? value.join('/') : (value ?? '');
}

/**
 * Whether a state-changing request came from this site. The session cookie is
 * SameSite=Lax, which already keeps it off another site's POST; checking the
 * Origin as well covers browsers that treat Lax loosely.
 */
export function sameOrigin(request: Request): boolean {
  const origin = request.headers.get('Origin');
  return origin === null
    ? request.method === 'GET' || request.method === 'HEAD'
    : origin === new URL(request.url).origin;
}
