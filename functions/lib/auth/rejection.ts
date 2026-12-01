// Copied from ciphermaniac-events functions/lib/auth/rejection.ts at 4daa14fc613b4da5117d1b59a2d4638c743e79bf; without the proofs bucket, which the events site's sweep empties.
import { randomHandle } from '../../../shared/accounts/handle.js';
import type { D1Like } from '../types.js';
import type { Profile } from './oauth.js';
import { verifiedEmail } from './session.js';
import { profileAccount } from './signup.js';

/** Remove provider responses still waiting for the same rejected identity. */
function pendingRemoval(db: D1Like, profile: Profile) {
  return db
    .prepare(
      "DELETE FROM pending_signups WHERE (json_extract(profile, '$.provider') = ? " +
        "AND json_extract(profile, '$.subject') = ?) OR (json_extract(profile, '$.emailVerified') = 1 " +
        "AND lower(trim(json_extract(profile, '$.email'))) = ?)"
    )
    .bind(profile.provider, profile.subject, verifiedEmail(profile));
}

/**
 * Forget an unchecked legacy account's online submissions while preserving
 * its opaque ownership ID, including any store's last Manager. Every write
 * rechecks age_checked_at: a concurrent passing age check is never erased.
 */
export async function rejectSignup(db: D1Like, profile: Profile): Promise<void> {
  const account = await profileAccount(db, profile);
  const user = account?.age_checked_at === null ? account : null;
  const statements = user ? legacyRemoval(db, user.id) : [];
  await db.batch([pendingRemoval(db, profile), ...statements]);
}

function legacyRemoval(db: D1Like, userId: string) {
  const target = '(SELECT id FROM users WHERE id = ? AND age_checked_at IS NULL)';
  const deletes = ['sessions', 'identities', 'handle_changes', 'duplicate_emails_backup', 'report_devices', 'staff'];
  const waits = db
    .prepare(
      'DELETE FROM pending_signups WHERE EXISTS (SELECT 1 FROM identities i ' +
        `WHERE i.user_id IN ${target} AND i.provider = json_extract(profile, '$.provider') ` +
        "AND i.subject = json_extract(profile, '$.subject'))"
    )
    .bind(userId);
  const applications = db.prepare(`DELETE FROM applications WHERE user_id IN ${target}`).bind(userId);
  const decks = db.prepare(`DELETE FROM decklists WHERE account IN ${target}`).bind(userId);
  const filings = db.prepare(`UPDATE report_history SET account_id = NULL WHERE account_id IN ${target}`).bind(userId);
  const scrub = db
    .prepare(
      'UPDATE users SET email = NULL, avatar = NULL, pop_id = NULL, first_name = NULL, last_name = NULL, ' +
        "birth_date = NULL, handle = ?, public_profile = 0, profile_name = 'handle', role = 'revoked', " +
        'role_at = NULL, role_by = NULL WHERE id = ? AND age_checked_at IS NULL'
    )
    .bind(randomHandle(), userId);
  return [
    waits,
    applications,
    decks,
    filings,
    ...deletes.map(table => db.prepare(`DELETE FROM ${table} WHERE user_id IN ${target}`).bind(userId)),
    scrub
  ];
}
