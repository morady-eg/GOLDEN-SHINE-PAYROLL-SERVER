-- One settings table for the whole server: a setting is a row, never a column in code and never a
-- constant in a handler. /settings reads and writes this table, and the grace unification reads the
-- same rows (`attendance.grace_minutes`), so there are not two places to look.
CREATE TABLE IF NOT EXISTS settings (
 key TEXT PRIMARY KEY CHECK(length(key) BETWEEN 3 AND 80 AND key GLOB '[a-z][a-z0-9_.]*'),
 value_json TEXT NOT NULL CHECK(json_valid(value_json) AND length(value_json)<=4000),
 updated_by_user_id TEXT NOT NULL REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_settings_updated ON settings(updated_at DESC);
