// Copied from ciphermaniac-events functions/lib/auth/providers.ts at 4daa14fc613b4da5117d1b59a2d4638c743e79bf.
/**
 * Which sign-in buttons the site should show: Google and Discord as far as
 * each is configured, username and password through Clerk, and the local dev
 * sign-in.
 */

import { clerkKeys } from './clerk.js';
import { type AuthEnv, configuredOAuth, devLoginEnabled, type ProviderId } from './oauth.js';

export function availableProviders(env: AuthEnv): ProviderId[] {
  const clerk = clerkKeys(env) ? (['clerk'] as const) : [];
  const dev = devLoginEnabled(env) ? (['dev'] as const) : [];
  return [...configuredOAuth(env), ...clerk, ...dev];
}
