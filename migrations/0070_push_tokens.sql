-- Push delivery for the notification feed. One row per device: a device that registers again
-- replaces its token instead of adding a second row, so a rotated FCM token never leaves a dead
-- one behind. The notifications table stays the record of what was sent; this is the channel.
CREATE TABLE IF NOT EXISTS push_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  device_id TEXT NOT NULL REFERENCES devices(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  token TEXT NOT NULL CHECK (length(trim(token)) BETWEEN 20 AND 4096),
  platform TEXT NOT NULL DEFAULT 'android' CHECK (platform IN ('android','ios','web')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(device_id),
  UNIQUE(token)
);
CREATE INDEX IF NOT EXISTS idx_push_tokens_user ON push_tokens(user_id);
