// Copied from ciphermaniac-events functions/api/me.ts at 4daa14fc613b4da5117d1b59a2d4638c743e79bf; GET only, with the account read alone.
/**
 * GET /api/me — who is signed in, which sign-in buttons to show, and Clerk's
 * publishable key when username and password sign-in is one of them.
 */

import { jsonResponse, PRIVATE } from '../lib/api/responses.js';
import type { Context } from '../lib/auth/env.js';
import { clerkKeys } from '../lib/auth/clerk.js';
import { availableProviders } from '../lib/auth/providers.js';
import { currentUser } from '../lib/auth/session.js';

export async function onRequestGet({ request, env }: Context): Promise<Response> {
  const user = env.TOURNAMENT_DB ? await currentUser(env.TOURNAMENT_DB, request) : null;
  const clerkKey = clerkKeys(env)?.publishableKey ?? null;
  return jsonResponse({ user, providers: availableProviders(env), clerkKey }, PRIVATE);
}
