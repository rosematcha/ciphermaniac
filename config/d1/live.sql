-- D1 database `ciphermaniac-live` (binding LIVE_DB). Votes: one row per device per seat
-- per event, emptied every Tuesday by the Live Reports Reset workflow. Applied
-- by hand; rerunning is safe.
CREATE TABLE IF NOT EXISTS votes (
  slug TEXT NOT NULL,
  seat TEXT NOT NULL,
  voter TEXT NOT NULL,
  archetype TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (slug, seat, voter)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS votes_by_voter ON votes (slug, voter);

CREATE TABLE IF NOT EXISTS live_report_outbox (
  slug TEXT NOT NULL,
  seat TEXT NOT NULL,
  revision INTEGER NOT NULL,
  published_revision INTEGER NOT NULL DEFAULT 0,
  last_attempted INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (slug, seat)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS live_report_outbox_dirty ON live_report_outbox (slug)
  WHERE revision > published_revision;

-- Formats typed into the tier list's Formats tab, one row per name folded to
-- lowercase. Counts only: nothing about who asked is stored. Not emptied by
-- the weekly reset.
CREATE TABLE IF NOT EXISTS format_requests (
  name_key TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  count INTEGER NOT NULL,
  first_seen INTEGER NOT NULL,
  last_seen INTEGER NOT NULL
) WITHOUT ROWID;
-- Draft's signed-in seasons (shared/draft, functions/api/draft). Accounts live
-- in the accounts database; `account` here is its users.id, never joined.

-- One row per event Draft follows. `state` is shared/draft/event EventState;
-- `sync` changes with every house step, so a pick or a second step that read
-- an older state lands nothing.
CREATE TABLE IF NOT EXISTS draft_events (
  slug TEXT PRIMARY KEY,
  season TEXT NOT NULL,
  state TEXT NOT NULL,
  hash TEXT NOT NULL DEFAULT '',
  sync TEXT NOT NULL
) WITHOUT ROWID;

-- `body` is shared/draft/book Market; `version` and `status` repeat its fields
-- so a pick can be checked against them in SQL. `token` names the last write.
-- A rowid table, so markets read back in the order they opened.
CREATE TABLE IF NOT EXISTS draft_markets (
  slug TEXT NOT NULL,
  id TEXT NOT NULL,
  body TEXT NOT NULL,
  version INTEGER NOT NULL,
  status TEXT NOT NULL,
  token TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (slug, id)
);

-- A season's wallet. `riding` is the stake on open picks, so balance plus
-- riding is what the leaderboard ranks. `weekend` is the latest weekend
-- (shared/live/draftDay weekendOf) the season has a pick on, and `week` its
-- net there: what its settled picks paid less their stakes.
CREATE TABLE IF NOT EXISTS draft_wallets (
  season TEXT NOT NULL,
  account TEXT NOT NULL,
  balance INTEGER NOT NULL,
  riding INTEGER NOT NULL DEFAULT 0,
  weekend TEXT NOT NULL DEFAULT '',
  week INTEGER NOT NULL DEFAULT 0,
  token TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (season, account)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS draft_wallets_rank ON draft_wallets (season, balance + riding);

-- Every pick: `kind` is market, deck, card or house, `market` the market ID,
-- the deck pick's tier and deck, the card's set and number, or 'house'. `body`
-- is the shared Pick, DeckPick, CardPick or HousePick; `paid` and `result` are
-- set once, by the step whose `token` they carry.
CREATE TABLE IF NOT EXISTS draft_picks (
  id INTEGER PRIMARY KEY,
  season TEXT NOT NULL,
  account TEXT NOT NULL,
  slug TEXT NOT NULL,
  kind TEXT NOT NULL,
  market TEXT NOT NULL,
  body TEXT NOT NULL,
  stake INTEGER NOT NULL,
  safe INTEGER NOT NULL DEFAULT 0,
  at INTEGER NOT NULL,
  result TEXT,
  paid INTEGER,
  token TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS draft_picks_open ON draft_picks (slug, market) WHERE result IS NULL;
CREATE INDEX IF NOT EXISTS draft_picks_by_account ON draft_picks (account, season);
CREATE INDEX IF NOT EXISTS draft_picks_token ON draft_picks (token);
CREATE UNIQUE INDEX IF NOT EXISTS draft_picks_house ON draft_picks (account, slug) WHERE kind = 'house';
