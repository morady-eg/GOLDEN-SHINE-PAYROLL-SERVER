-- Enforce one active session per device at the database boundary.
-- Existing active duplicates must be reconciled before this migration is applied.
CREATE UNIQUE INDEX IF NOT EXISTS idx_sessions_one_active_per_device
ON sessions(device_id)
WHERE revoked_at IS NULL;
