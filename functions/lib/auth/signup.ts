// Copied from ciphermaniac-events functions/lib/auth/signup.ts at 4daa14fc613b4da5117d1b59a2d4638c743e79bf; with sha256 from lib/api/sha256.ts.
/**
 * The age check between a provider's sign-in and an account. Ciphermaniac
 * holds no accounts for anyone under 16 (shared/accounts/age.ts), so a sign-in that
 * would make an account, or reach one made before the check existed, makes
 * nothing yet: the provider's answer waits here, under a token in a cookie,
 * for a birth date. One old enough becomes the account with the year alone kept;
 * anyone else's is deleted. Each wait is used once and lasts fifteen minutes;
 * one that ran out goes at the next sign-up, age check or idle sweep, which
 * runs every fifteen minutes.
 */

import type { D1Like } from '../types.js';
import type { Profile } from './oauth.js';
import { sha256 } from '../api/sha256.js';
import { randomToken, verifiedEmail } from './session.js';

export const SIGNUP_SECONDS = 15 * 60;

/** Providers whose name is a username the person typed, not a display name. */
const TYPED_NAMES = new Set<Profile['provider']>(['clerk', 'dev']);

/** A sign-up taken back out of its wait: the provider's answer, and where to go once in. */
interface HeldSignup {
  profile: Profile;
  next: string;
}

/** The account a sign-in reaches: the identity's owner, else its verified email's. One read. */
export function profileAccount(db: D1Like, profile: Profile) {
  return db
    .prepare(
      'SELECT id, age_checked_at FROM users WHERE id = COALESCE(' +
        '(SELECT user_id FROM identities WHERE provider = ? AND subject = ?), ' +
        '(SELECT id FROM users WHERE email IS NOT NULL AND email = ?))'
    )
    .bind(profile.provider, profile.subject, verifiedEmail(profile))
    .first<{ id: string; age_checked_at: number | null }>();
}

/**
 * Whether this sign-in has to pass the age check first: no account has the
 * identity or its verified email, or the one that does never passed it (made
 * before the check existed).
 */
export async function needsAgeCheck(db: D1Like, profile: Profile): Promise<boolean> {
  return !(await profileAccount(db, profile))?.age_checked_at;
}

/**
 * Keeps the provider's answer for the age check and returns the cookie's
 * token. A provider's display name is never kept (accounts start with a
 * random username), so it is dropped here too, except the username typed
 * at a Clerk or dev sign-up, which the account starts with when it is free.
 */
export async function holdSignup(db: D1Like, profile: Profile, next: string, now = Date.now()): Promise<string> {
  const token = randomToken();
  const kept: Profile = { ...profile, name: TYPED_NAMES.has(profile.provider) ? profile.name : '' };
  await db.batch([
    sweepSignups(db, now),
    db
      .prepare('INSERT INTO pending_signups (token_hash, profile, next, expires_at) VALUES (?, ?, ?, ?)')
      .bind(await sha256(token), JSON.stringify(kept), next, now + SIGNUP_SECONDS * 1000)
  ]);
  return token;
}

function readProfile(value: string): Profile | null {
  try {
    const parsed = JSON.parse(value) as Partial<Profile>;
    return typeof parsed.provider === 'string' && typeof parsed.subject === 'string' ? (parsed as Profile) : null;
  } catch {
    return null;
  }
}

/** Whether a wait is still there for `token`, read without using it up: one lookup by its key. */
export async function signupWaits(db: D1Like, token: string, now = Date.now()): Promise<boolean> {
  const row = await db
    .prepare('SELECT 1 AS waits FROM pending_signups WHERE token_hash = ? AND expires_at > ?')
    .bind(await sha256(token), now)
    .first<{ waits: number }>();
  return row !== null;
}

/** Deletes every wait that ran out. Each sign-up, each age check and the idle sweep run it. */
export const sweepSignups = (db: D1Like, now: number) =>
  db.prepare('DELETE FROM pending_signups WHERE expires_at <= ?').bind(now);

/**
 * Takes the wait out, once: two requests with one token cannot both make an
 * account, as only one delete returns the row. Null when there is none or it
 * ran out.
 */
export async function takeSignup(db: D1Like, token: string, now = Date.now()): Promise<HeldSignup | null> {
  const [taken] = await db.batch([
    db
      .prepare('DELETE FROM pending_signups WHERE token_hash = ? AND expires_at > ? RETURNING profile, next')
      .bind(await sha256(token), now),
    sweepSignups(db, now)
  ]);
  const row = (taken?.results as { profile: string; next: string }[] | undefined)?.[0] ?? null;
  const profile = row ? readProfile(row.profile) : null;
  return row && profile ? { profile, next: row.next } : null;
}
