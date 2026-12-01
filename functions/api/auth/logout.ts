// Copied from ciphermaniac-events functions/api/auth/logout.ts at 4daa14fc613b4da5117d1b59a2d4638c743e79bf.
/** POST /api/auth/logout — ends this browser's session. */

import { clearCookie, SESSION_COOKIE } from '../../lib/auth/cookies.js';
import { type Context, sameOrigin } from '../../lib/auth/env.js';
import { endSession } from '../../lib/auth/session.js';
import { jsonError } from '../../lib/api/responses.js';

export async function onRequestPost({ request, env }: Context): Promise<Response> {
  if (!sameOrigin(request)) {
    return jsonError('Forbidden', 403);
  }
  if (env.TOURNAMENT_DB) {
    await endSession(env.TOURNAMENT_DB, request);
  }
  return new Response(null, {
    status: 204,
    headers: { 'Set-Cookie': clearCookie(request, SESSION_COOKIE), 'Cache-Control': 'no-store' }
  });
}
