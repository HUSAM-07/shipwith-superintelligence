-- Indexes for reads that scanned whole tables: an account's groups on every page load, and the
-- maintenance cron's sweeps every 15 minutes.
CREATE INDEX IF NOT EXISTS groups_account ON groups_(account_id, created_at);
CREATE INDEX IF NOT EXISTS inbound_seen_age ON inbound_seen(created_at);
CREATE INDEX IF NOT EXISTS tasks_running ON tasks(started_at) WHERE status = 'running';
CREATE INDEX IF NOT EXISTS notifications_read ON notifications(created_at) WHERE read_at IS NOT NULL;
