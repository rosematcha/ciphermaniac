-- Copied from ciphermaniac-events config/d1/tournaments.sql at 4daa14fc613b4da5117d1b59a2d4638c743e79bf.
-- The events repo owns this database and its migrations; the account tests run against this copy.
-- D1 database `ciphermaniac-tournaments` (binding TOURNAMENT_DB): accounts,
-- sessions, and the tournaments organizers run on the site. Applied by hand;
-- rerunning is safe.

-- One row per person. Sign-in is Google or Discord only; `identities` maps
-- each provider account to its user, and two providers that report the same
-- verified email land on the same user.
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT,
  avatar TEXT,
  -- What the player tells us about themselves, so decklists and pairings can
  -- be matched to the organizer's player list without typing it every time.
  -- `birth_date` is the year alone, written 02/27/YYYY as TOM files do: an
  -- account is made only for someone 18 or older (shared/accounts/age.ts),
  -- checked against a full date that is not kept.
  pop_id TEXT,
  first_name TEXT,
  last_name TEXT,
  birth_date TEXT,
  created_at INTEGER NOT NULL,
  -- What the account may do beyond playing: NULL for a player, 'organizer'
  -- (may start events), 'revoked' (was an organizer; keeps the events it owns)
  -- or 'admin'. `role_at` and `role_by` say when and by which admin it last
  -- changed; `role_by` is NULL when a migration set it.
  role TEXT,
  role_at INTEGER,
  role_by TEXT,
  -- The Username (shared/accounts/handle.ts): lowercase, one to an account
  -- counting usernames that differ only in separators as the same, and the
  -- public profile's address, /u/<handle>. Every account has one from its
  -- first sign-in; the column is nullable only because a migration added it.
  handle TEXT,
  -- Whether the account's history is public at /u/<handle>, and the name the
  -- profile shows: 'real' (the player profile's, or the username without
  -- one) or 'handle'.
  public_profile INTEGER NOT NULL DEFAULT 0,
  profile_name TEXT NOT NULL DEFAULT 'real',
  -- When the account passed the age check (functions/lib/auth/signup.ts).
  -- NULL only on an account made before the check existed: it holds no
  -- session (sessionUserQuery reads it as no one) and passes the check at its
  -- next sign-in.
  age_checked_at INTEGER,
  -- When the account was offered its username and name (functions/api/me/setup.ts):
  -- at the age check for a new one, once at a later visit for one made before.
  setup_offered_at INTEGER,
  -- The birth year the account gave at its age check, which the 18+ rules
  -- read (shared/accounts/age.ts); only another age check changes it, never
  -- the player profile's `birth_date`. NULL without one.
  age_birth_year INTEGER
);
-- Provider writes normalize verified emails before storing or looking them up.
CREATE UNIQUE INDEX IF NOT EXISTS users_by_verified_email ON users (email) WHERE email IS NOT NULL;
-- At most one account holds a POP ID. Partial, like the indexes below: most
-- rows hold NULL, and a NULL costs no index row on write.
CREATE UNIQUE INDEX IF NOT EXISTS users_by_pop_id ON users (pop_id) WHERE pop_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS users_by_role ON users (role) WHERE role IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS users_by_handle ON users (handle);
-- Queries name this expression as written here, or SQLite won't use the index.
CREATE UNIQUE INDEX IF NOT EXISTS users_by_handle_key ON users (replace(replace(replace(handle, '.', ''), '-', ''), '_', ''));

-- Public profile links and the ordered event codes of up to three pinned results.
CREATE TABLE IF NOT EXISTS profile_preferences (
  user_id TEXT PRIMARY KEY,
  links TEXT NOT NULL DEFAULT '{}',
  pins TEXT NOT NULL DEFAULT '[]'
) WITHOUT ROWID;

-- Each change of an account's username, kept a day: an account changes it at
-- most three times in a day, and a username it let go (`old_key`, as
-- handleKey gives it) stays its own for that day, so no one else can take it
-- the moment it changes. `handle` is the username it changed to, and
-- `token` the request's own, so only the request that wrote a record may
-- make the change it records.
CREATE TABLE IF NOT EXISTS handle_changes (
  user_id TEXT NOT NULL,
  at INTEGER NOT NULL,
  old_key TEXT NOT NULL,
  handle TEXT NOT NULL,
  token TEXT NOT NULL,
  PRIMARY KEY (user_id, at)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS handle_changes_by_key ON handle_changes (old_key, at);

-- Migration 0008 preserves the original claims it clears from older accounts.
CREATE TABLE IF NOT EXISTS duplicate_emails_backup (
  user_id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  cleared_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS identities (
  provider TEXT NOT NULL,
  subject TEXT NOT NULL,
  user_id TEXT NOT NULL,
  PRIMARY KEY (provider, subject)
) WITHOUT ROWID;
-- The account page lists a user's providers; without this that read scans every account's.
CREATE INDEX IF NOT EXISTS identities_by_user ON identities (user_id);

-- The cookie holds the session token; only its SHA-256 is stored. `auth_at`
-- is when the sign-in it was made on was proven (ms); NULL from before that
-- was kept, read as when it was made.
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  auth_at INTEGER
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS sessions_by_user ON sessions (user_id);

-- A sign-up waiting on its age check (functions/lib/auth/signup.ts): the
-- provider's answer, under the SHA-256 of the token in its cookie, for
-- fifteen minutes. Taken out once, by the check; an adult's becomes the
-- account and anyone else's is deleted.
CREATE TABLE IF NOT EXISTS pending_signups (
  token_hash TEXT PRIMARY KEY,
  profile TEXT NOT NULL,
  next TEXT NOT NULL,
  expires_at INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS pending_signups_by_expiry ON pending_signups (expires_at);

-- A tournament is one JSON document (shared/tournament/types.ts) with a
-- version that every write bumps, so two staff saving at once cannot silently
-- overwrite each other. `pending` holds results entered on the site that a
-- TOM-run event has not taken in yet. `player_keys` maps POP IDs to the
-- public keys the event's page shows instead (shared/tournament/view.ts).
CREATE TABLE IF NOT EXISTS tournaments (
  code TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  mode TEXT NOT NULL,
  state TEXT NOT NULL,
  pending TEXT NOT NULL DEFAULT '[]',
  -- Results players reported from the event's page and staff have not settled.
  reports TEXT NOT NULL DEFAULT '[]',
  settings TEXT NOT NULL DEFAULT '{}',
  player_keys TEXT NOT NULL DEFAULT '{}',
  -- POP ID to the archetype each player is on, set by staff or with a decklist.
  decks TEXT NOT NULL DEFAULT '{}',
  staff_token TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  -- The store that runs the event (see `stores`); NULL for an event a
  -- Community organizer or an Admin runs under their own name, which is
  -- never sanctioned.
  store_id TEXT,
  -- The day a Community organizer's event is on (YYYY-MM-DD), held one to an
  -- owner by the index below: one event per date. NULL for a store's event
  -- and an Admin's.
  community_day TEXT,
  last_import_at INTEGER,
  -- What players asked staff for from the event's page (shared/tournament/requests.ts).
  requests TEXT NOT NULL DEFAULT '[]',
  -- The account on the event's staff that may approve a result correction as
  -- the organizer may (shared/tournament/corrections.ts); NULL for none.
  head_judge TEXT,
  -- The highest round each pod has ever paired, as JSON; only ever rises
  -- (shared/tournament/corrections.ts).
  paired_through TEXT NOT NULL DEFAULT '{}',
  -- What staff checked for each player before round 1, as JSON
  -- (shared/tournament/checkins.ts).
  checkins TEXT NOT NULL DEFAULT '{}',
  -- POP ID to the archetype each player's pasted list reads as; `decks`, set
  -- by staff, wins over it (shared/tournament/archetypes.ts).
  inferred_decks TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS tournaments_of_store ON tournaments (store_id) WHERE store_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS tournaments_one_community_day ON tournaments (owner_id, community_day)
  WHERE community_day IS NOT NULL;
-- On the owner alone: an index that also held `updated_at` would be rewritten
-- by every save, a second row written each time, and the organizer's list
-- sorts its few rows itself.
CREATE INDEX IF NOT EXISTS tournaments_of_owner ON tournaments (owner_id);
-- Events not yet ended, for the sweep that ends one left idle (functions/api/tournaments/idle.ts).
-- On the finished flag alone, which only an end or a reopen rewrites.
CREATE INDEX IF NOT EXISTS tournaments_by_finished ON tournaments (coalesce(json_extract(settings, '$.finished'), 0));

-- Who joined an event's staff through its invite link, and when, so the
-- organizer can see everyone the link let in and remove one of them.
CREATE TABLE IF NOT EXISTS staff (
  code TEXT NOT NULL,
  user_id TEXT NOT NULL,
  joined_at INTEGER,
  PRIMARY KEY (code, user_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS staff_by_user ON staff (user_id);

-- One decklist per player per tournament; resubmitting replaces it. The
-- archetype is the player's own word, kept here until staff apply it: a
-- player cannot set what the public page says someone else is on. Players
-- need no account: `user_id` holds the identity the list was submitted under
-- (`pop:<Player ID>`, or `name:["first","last"]` at an unsanctioned event),
-- and `owner_token` the SHA-256 of the token the submitting device keeps. The
-- token reads the list back and is the only way to replace or withdraw it;
-- staff can clear it (NULL) so the next submission under those details
-- takes the list over.
CREATE TABLE IF NOT EXISTS decklists (
  code TEXT NOT NULL,
  user_id TEXT NOT NULL,
  pop_id TEXT NOT NULL,
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL,
  -- The year alone (02/27/YYYY), '' at an unsanctioned event. `deck` is
  -- emptied as the event ends when the player may be under 18; the archetype
  -- stays (functions/lib/tournaments/store.ts).
  birth_date TEXT NOT NULL,
  deck TEXT NOT NULL,
  archetype TEXT,
  submitted_at INTEGER NOT NULL,
  owner_token TEXT,
  -- The account the list belongs to, when a signed-in account that is the
  -- list's player sent it; that account may replace or withdraw it from any
  -- device.
  account TEXT,
  -- 'digital' for a pasted list, 'paper' for one handed to staff, whose
  -- `deck` is ''.
  deck_mode TEXT NOT NULL DEFAULT 'digital',
  PRIMARY KEY (code, user_id)
) WITHOUT ROWID;
-- The lists an account holds: its data export and the wipe that unlinks them.
-- Without this they read every list there is.
CREATE INDEX IF NOT EXISTS decklists_by_account ON decklists (account) WHERE account IS NOT NULL;

-- Deck checks staff record during an event (shared/tournament/deckChecks.ts).
-- Append-only: an edit is a new row whose `replaces` names the row it
-- edits, and a removal one with `removed` set, so every version stays with
-- the account that wrote it (`recorded_by`) and when. A row is replaced at
-- most once. `player_id` is the player's ID in the event's document and
-- `player_name` their name when the row was written. The checker is a staff
-- account (`checker_id`, `checker_name` '') or a name typed in (`checker_id`
-- NULL); a deleted account leaves both empty, and `recorded_by` NULL.
CREATE TABLE IF NOT EXISTS deck_checks (
  code TEXT NOT NULL,
  id TEXT NOT NULL,
  player_id TEXT NOT NULL,
  player_name TEXT NOT NULL,
  round INTEGER NOT NULL,
  checker_id TEXT,
  checker_name TEXT NOT NULL,
  result TEXT NOT NULL CHECK (result IN ('pass', 'fail')),
  notes TEXT NOT NULL,
  recorded_by TEXT,
  recorded_at INTEGER NOT NULL,
  replaces TEXT,
  removed INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (code, id)
) WITHOUT ROWID;
CREATE UNIQUE INDEX IF NOT EXISTS deck_checks_replaced ON deck_checks (code, replaces) WHERE replaces IS NOT NULL;
CREATE INDEX IF NOT EXISTS deck_checks_by_checker ON deck_checks (checker_id) WHERE checker_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS deck_checks_by_recorder ON deck_checks (recorded_by) WHERE recorded_by IS NOT NULL;

-- Penalty notes staff record during an event (shared/tournament/penaltyNotes.ts),
-- a staff record shaped as deck_checks is: append-only, an edit a new
-- row whose `replaces` names the row it edits and a removal one with `removed`
-- set, each with the account that wrote it (`recorded_by`) and when. A row is
-- replaced at most once. The judge is a staff account (`judge_id`,
-- `judge_name` '') or a name typed in (`judge_id` NULL); a deleted account
-- leaves both empty, and `recorded_by` NULL. A note issues nothing: no result,
-- drop or standing reads this table.
CREATE TABLE IF NOT EXISTS penalty_notes (
  code TEXT NOT NULL,
  id TEXT NOT NULL,
  player_id TEXT NOT NULL,
  player_name TEXT NOT NULL,
  round INTEGER NOT NULL,
  judge_id TEXT,
  judge_name TEXT NOT NULL,
  penalty TEXT NOT NULL CHECK (
    penalty IN ('caution', 'warning', 'double-prize', 'quadruple-prize', 'game-loss', 'match-loss', 'disqualification')
  ),
  notes TEXT NOT NULL,
  recorded_by TEXT,
  recorded_at INTEGER NOT NULL,
  replaces TEXT,
  removed INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (code, id)
) WITHOUT ROWID;
CREATE UNIQUE INDEX IF NOT EXISTS penalty_notes_replaced ON penalty_notes (code, replaces) WHERE replaces IS NOT NULL;
CREATE INDEX IF NOT EXISTS penalty_notes_by_judge ON penalty_notes (judge_id) WHERE judge_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS penalty_notes_by_recorder ON penalty_notes (recorded_by) WHERE recorded_by IS NOT NULL;

-- Result corrections (shared/tournament/corrections.ts).
-- One row per correction, written in the same batch as the event it changes
-- and only where that write lands (`version` is the event's version after
-- it). Rows are only added. `approved_by` is the approving account, NULL once
-- it is deleted; `role` says as what it approved, and `alone` that the
-- organizer approved with no head judge named. `during` is the round being
-- played at the time, always the corrected round's next.
CREATE TABLE IF NOT EXISTS result_corrections (
  code TEXT NOT NULL,
  id TEXT NOT NULL,
  version INTEGER NOT NULL,
  pod TEXT NOT NULL,
  round INTEGER NOT NULL,
  table_no INTEGER NOT NULL,
  p1 TEXT NOT NULL,
  p2 TEXT NOT NULL,
  from_outcome TEXT NOT NULL,
  to_outcome TEXT NOT NULL,
  note TEXT NOT NULL,
  approved_by TEXT,
  role TEXT NOT NULL CHECK (role IN ('organizer', 'head-judge')),
  alone INTEGER NOT NULL,
  during INTEGER NOT NULL,
  recorded_at INTEGER NOT NULL,
  PRIMARY KEY (code, id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS result_corrections_by_approver ON result_corrections (approved_by)
  WHERE approved_by IS NOT NULL;

-- Reporting tokens contain seat submissions; caller-supplied device IDs and
-- sign-in do not verify who holds a seat. All player results need staff acceptance.
-- Staff release a row when a player changes phones.
CREATE TABLE IF NOT EXISTS report_devices (
  code TEXT NOT NULL,
  player_id TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  device TEXT NOT NULL,
  claimed_at INTEGER NOT NULL,
  -- The account that is this player at this event, when an account made or
  -- took the row: its Claim at an unsanctioned event, or its POP ID at a
  -- sanctioned one. That account reports from any of its devices.
  user_id TEXT,
  PRIMARY KEY (code, player_id)
) WITHOUT ROWID;
-- An account's Claims, for its history; unique, so an account is one player per event.
CREATE UNIQUE INDEX IF NOT EXISTS report_devices_by_account ON report_devices (user_id, code) WHERE user_id IS NOT NULL;

-- Wrong birth years given with a Player ID at a sanctioned event, per event
-- and Player ID, so the year cannot be guessed: past five, the Player ID is
-- refused until `locked_until` (epoch ms), a minute and doubling with each
-- wrong try after, up to an hour. A right year clears the row, and staff
-- clear it when they free a player's device.
CREATE TABLE IF NOT EXISTS identify_failures (
  code TEXT NOT NULL,
  pop_id TEXT NOT NULL,
  failures INTEGER NOT NULL,
  locked_until INTEGER NOT NULL,
  PRIMARY KEY (code, pop_id)
) WITHOUT ROWID;

-- The events each POP ID plays in, at sanctioned events only (an event's
-- player IDs are POP IDs there), whether or not an account holds that POP ID
-- yet: an account that enters it later sees every past event at once. Kept
-- with every change to an event's player list or sanctioned setting.
CREATE TABLE IF NOT EXISTS pop_history (
  pop_id TEXT NOT NULL,
  code TEXT NOT NULL,
  PRIMARY KEY (pop_id, code)
) WITHOUT ROWID;

-- The ended events an account wiped from its History
-- (functions/lib/accounts/wipe.ts): their codes alone, so History leaves
-- them out however the account is found in them. Events it plays later,
-- whenever they were made, still show.
CREATE TABLE IF NOT EXISTS history_hidden (
  user_id TEXT NOT NULL,
  code TEXT NOT NULL,
  PRIMARY KEY (user_id, code)
) WITHOUT ROWID;

-- The winners of each finished event, one player ID per division, as its
-- final standings place them (firstPlaces in shared/tournament/tdf.ts).
-- Written as the event ends and again as a finished event changes; History
-- joins them to the account through the same player ID it finds it by.
CREATE TABLE IF NOT EXISTS event_wins (
  code TEXT NOT NULL,
  player_id TEXT NOT NULL,
  PRIMARY KEY (code, player_id)
) WITHOUT ROWID;

-- Badges granted by hand (shared/accounts/achievements.ts): the developer,
-- contributors with how many of their issues or changes were accepted; and
-- Beta tester or Early adopter, granted as an account is made. Gone with the
-- account.
CREATE TABLE IF NOT EXISTS account_badges (
  user_id TEXT NOT NULL,
  badge TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 1,
  granted_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, badge)
) WITHOUT ROWID;
-- Counts Early adopters against their limit.
CREATE INDEX IF NOT EXISTS account_badges_badge ON account_badges (badge);

-- Accounts asking to become organizers, and what an admin decided. The POP
-- ID and name are the profile as it stood when the account applied. The
-- proof_* columns are from when an Application carried a proof file; nothing
-- reads or writes them, and a later migration drops them (see 0020).
CREATE TABLE IF NOT EXISTS applications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  -- 'pending', 'approved' or 'rejected'.
  status TEXT NOT NULL,
  pop_id TEXT NOT NULL,
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL,
  explanation TEXT NOT NULL DEFAULT '',
  proof_key TEXT,
  proof_type TEXT,
  proof_size INTEGER,
  created_at INTEGER NOT NULL,
  decided_at INTEGER,
  -- The deciding admin's account id, and their note to the applicant.
  decided_by TEXT,
  note TEXT,
  -- What the applicant said of the store they apply for, as JSON
  -- (shared/accounts/stores.ts StoreApplication). Approving makes the store
  -- from it, with the applicant its Manager.
  store TEXT
);
CREATE INDEX IF NOT EXISTS applications_by_user ON applications (user_id, created_at);
-- Not partial on 'pending': a lookup against a partial index on a value plans as a scan of it.
CREATE INDEX IF NOT EXISTS applications_by_status ON applications (status, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS applications_one_pending ON applications (user_id) WHERE status = 'pending';

-- Proof files uploaded and not yet sent, from when Applications carried them.
-- Unused, and dropped with the proof_* columns above.
CREATE TABLE IF NOT EXISTS proof_uploads (
  user_id TEXT PRIMARY KEY,
  key TEXT NOT NULL,
  type TEXT NOT NULL,
  size INTEGER NOT NULL
) WITHOUT ROWID;

-- A Play! Pokémon league location that runs events on the site
-- (shared/accounts/stores.ts), one per league ID. A store with no league ID
-- is unsanctioned: an Admin made it ahead of its certification, it runs
-- unsanctioned events only and stays off the locator. 'active' or
-- 'revoked': a revoked store starts no events, and its events run on. Its
-- league nights and their exceptions are JSON (LeagueNight[] and
-- NightException[]), only ever replaced whole by a Manager.
CREATE TABLE IF NOT EXISTS stores (
  id TEXT PRIMARY KEY,
  league_id TEXT,
  status TEXT NOT NULL,
  name TEXT NOT NULL,
  address TEXT NOT NULL,
  city TEXT NOT NULL DEFAULT '',
  region TEXT NOT NULL DEFAULT '',
  postal TEXT NOT NULL DEFAULT '',
  country TEXT NOT NULL DEFAULT '',
  lat REAL,
  lon REAL,
  time_zone TEXT NOT NULL,
  website TEXT NOT NULL DEFAULT '',
  discord TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  details TEXT NOT NULL DEFAULT '',
  nights TEXT NOT NULL DEFAULT '[]',
  exceptions TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  status_at INTEGER,
  status_by TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS stores_by_league ON stores (league_id) WHERE league_id IS NOT NULL;
-- The active stores the locator's index lists, and the Admin's list by name.
CREATE INDEX IF NOT EXISTS stores_by_status ON stores (status, name);

-- Who belongs to a store: 'owner' (a Manager the store is handed over by),
-- 'manager' (edits the store, its staff and league nights) or 'staff' (runs
-- every event the store runs). A store has one Owner, never removed or
-- demoted, so it always keeps someone who manages it.
CREATE TABLE IF NOT EXISTS store_members (
  store_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  role TEXT NOT NULL,
  added_at INTEGER NOT NULL,
  PRIMARY KEY (store_id, user_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS store_members_by_user ON store_members (user_id);
CREATE UNIQUE INDEX IF NOT EXISTS store_members_one_owner ON store_members (store_id) WHERE role = 'owner';

-- A link a Manager made to let one person into the store as `role`, under
-- the SHA-256 of its token; used once, and good for a week.
CREATE TABLE IF NOT EXISTS store_invites (
  token_hash TEXT PRIMARY KEY,
  store_id TEXT NOT NULL,
  role TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS store_invites_by_store ON store_invites (store_id);

-- Each event made, kept a day, by who made it ('user:<id>' or
-- 'store:<id>'), so the day's creations count deleted events too
-- (shared/tournament/limits.ts).
CREATE TABLE IF NOT EXISTS event_creations (
  owner TEXT NOT NULL,
  at INTEGER NOT NULL,
  id TEXT NOT NULL,
  PRIMARY KEY (owner, at, id)
) WITHOUT ROWID;

-- Proof files from when Store Applications carried them, awaiting deletion
-- from the private bucket.
CREATE TABLE IF NOT EXISTS proof_deletions (
  key TEXT PRIMARY KEY
) WITHOUT ROWID;

-- Clerk users of deleted accounts, held until Clerk confirms each is gone.
CREATE TABLE IF NOT EXISTS clerk_deletions (
  subject TEXT PRIMARY KEY
) WITHOUT ROWID;

-- Clerk sessions whose token has been exchanged for one of ours
-- (functions/lib/auth/clerk.ts): each is exchanged once. Kept a day.
CREATE TABLE IF NOT EXISTS clerk_sessions_used (
  session_id TEXT PRIMARY KEY,
  used_at INTEGER NOT NULL
) WITHOUT ROWID;
-- For the sweep of those kept past their day.
CREATE INDEX IF NOT EXISTS clerk_sessions_used_by_time ON clerk_sessions_used (used_at);

-- When each Clerk user's password last changed, as far as we know (ms); only
-- ever moved forward. Sessions proven before it end, and none is made.
CREATE TABLE IF NOT EXISTS clerk_password_cutoffs (
  subject TEXT PRIMARY KEY,
  changed_at INTEGER NOT NULL
) WITHOUT ROWID;

-- Clerk users Clerk has shut out (banned, locked, or deleted): no site
-- session is made while one stands, and the webhook ends the ones already
-- made. revoked_at and allowed_at order deliveries; a deletion is terminal.
CREATE TABLE IF NOT EXISTS clerk_revocations (
  subject TEXT PRIMARY KEY,
  revoked_at INTEGER NOT NULL,
  allowed_at INTEGER NOT NULL DEFAULT 0,
  terminal INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;

-- Password reset requests (functions/lib/auth/passwordReset.ts), under the
-- hash of the token in the asker's cookie; `subject` and `code_hash` stay
-- NULL for a request that named no one.
CREATE TABLE IF NOT EXISTS password_resets (
  token_hash TEXT PRIMARY KEY,
  subject TEXT,
  code_hash TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  -- When a submission claimed it to set the password; one at a time per account.
  claimed_at INTEGER
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS password_resets_by_subject ON password_resets (subject, created_at);
CREATE INDEX IF NOT EXISTS password_resets_by_expiry ON password_resets (expires_at);

-- Rate limits on password reset: a row per request an address (its hash)
-- made, or per code an account was sent, kept an hour.
CREATE TABLE IF NOT EXISTS reset_reservations (
  scope TEXT NOT NULL,
  key TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS reset_reservations_by_key ON reset_reservations (scope, key, at);
CREATE INDEX IF NOT EXISTS reset_reservations_by_time ON reset_reservations (at);
CREATE TABLE IF NOT EXISTS display_presets (
  store_id TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT NOT NULL COLLATE NOCASE,
  options TEXT NOT NULL,
  PRIMARY KEY (store_id, id),
  UNIQUE (store_id, name)
) WITHOUT ROWID;

-- Every report a player filed, as filed, with the account and seat claim time
-- behind it: staff review disputes from it after a result is accepted.
CREATE TABLE IF NOT EXISTS report_history (
  code TEXT NOT NULL,
  version INTEGER NOT NULL,
  player_id TEXT NOT NULL,
  report TEXT NOT NULL,
  account_id TEXT,
  claimed_at INTEGER,
  PRIMARY KEY (code, version, player_id)
) WITHOUT ROWID;
-- The reports an account filed: its data export and the wipe that unlinks them.
-- Without this they read every filing there is.
CREATE INDEX IF NOT EXISTS report_history_by_account ON report_history (account_id) WHERE account_id IS NOT NULL;
