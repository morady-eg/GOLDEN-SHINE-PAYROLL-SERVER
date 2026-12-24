-- Enforce the session policy at the database boundary as defense in depth.
-- This migration intentionally fails if legacy data already has multiple active
-- sessions for one device. Inspect and reconcile those rows before applying it.
CREATE UNIQUE INDEX IF NOT EXISTS idx_sessions_one_active_per_device
ON sessions(device_id)
WHERE revoked_at IS NULL;
