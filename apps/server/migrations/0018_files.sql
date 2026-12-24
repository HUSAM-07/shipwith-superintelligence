-- The Files page: one row per file a person uploaded, so they can be listed, renamed, sorted into
-- projects and deleted. The bytes stay in R2 (uploads/<id>); an agent's screenshots get no row.
CREATE TABLE IF NOT EXISTS files (
  id          TEXT PRIMARY KEY,
  account_id  TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  project_id  TEXT,
  bot_id      TEXT,                      -- the agent it was first sent to, if any
  name        TEXT NOT NULL,
  mime        TEXT NOT NULL,
  size        INTEGER NOT NULL,
  width       INTEGER,
  height      INTEGER,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS files_account ON files(account_id, created_at);

-- Accounts whose earlier attachments (sent before this table existed) were added from their chats.
CREATE TABLE IF NOT EXISTS files_imported (
  account_id  TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  at          INTEGER NOT NULL
);
