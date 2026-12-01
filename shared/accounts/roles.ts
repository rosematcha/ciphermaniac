// Copied from ciphermaniac-events shared/accounts/roles.ts at 4daa14fc613b4da5117d1b59a2d4638c743e79bf; only reading a role.
/**
 * What an account may do beyond playing. A player has no role. A Community
 * organizer runs unsanctioned events under its own name, within limits
 * (shared/tournament/limits.ts); any account 18 or older becomes one by asking. A
 * revoked one was a Community organizer, keeps the events it owns, and may
 * start no more. An Admin may do everything a Community organizer may, with
 * no limits, and decides store applications. Sanctioned events belong to a
 * Store (shared/accounts/stores.ts), never to a role; rights over one event
 * come from being its staff or its store's (shared/tournament/view.ts `Role`).
 */

export type AccountRole = 'community' | 'revoked' | 'admin';

const ROLES: readonly string[] = ['community', 'revoked', 'admin'] satisfies AccountRole[];

/** A stored role as one the code knows; anything else reads as no role at all. */
export function readAccountRole(value: unknown): AccountRole | null {
  return typeof value === 'string' && ROLES.includes(value) ? (value as AccountRole) : null;
}
