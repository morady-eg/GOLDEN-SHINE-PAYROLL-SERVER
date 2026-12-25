-- Group A: the first device for an account signs in directly, login can use the employee's
-- mobile, and a forgotten password can be reset.
--
-- Spec (new-server.md, "Passwords and devices", Dec 20): "First device logs in directly; any
-- other device needs ops approval." and "Forgot password: a registered device gets a push
-- notification; otherwise he enters mobile + national ID and the server answers with a code
-- on screen. Single use, 2 min, max 5 a day, then contact your supervisor."

-- The employee's own mobile and national ID are what the reset path matches on.
ALTER TABLE employees ADD COLUMN mobile TEXT;
ALTER TABLE employees ADD COLUMN national_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS uq_employees_mobile ON employees(mobile) WHERE mobile IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_employees_national_id ON employees(national_id) WHERE national_id IS NOT NULL;

-- A device may now be born approved, but only as the account's very first device, and only
-- by the system itself (approved_by stays NULL). Every later device is still born pending and
-- still needs an Ops decision, exactly as before.
DROP TRIGGER IF EXISTS trg_device_insert_guard;
CREATE TRIGGER IF NOT EXISTS trg_device_insert_guard
BEFORE INSERT ON devices
WHEN NOT (
  (NEW.status='pending'
    AND NEW.approved_by IS NULL AND NEW.approved_at IS NULL
    AND NEW.blocked_by IS NULL AND NEW.blocked_at IS NULL)
  OR
  (NEW.status='approved'
    AND NEW.approved_by IS NULL AND NEW.approved_at IS NOT NULL
    AND NEW.blocked_by IS NULL AND NEW.blocked_at IS NULL
    AND NOT EXISTS(SELECT 1 FROM devices d WHERE d.user_id=NEW.user_id))
)
OR length(NEW.device_fingerprint_hash)<40
OR NEW.device_fingerprint_hash GLOB '*[^A-Za-z0-9_-]*'
OR NOT EXISTS(SELECT 1 FROM users u WHERE u.id=NEW.user_id AND u.is_active=1)
BEGIN SELECT RAISE(ABORT,'DEVICE_INITIAL_STATE_INVALID'); END;

CREATE TRIGGER IF NOT EXISTS trg_device_first_auto_approved_audit
AFTER INSERT ON devices
WHEN NEW.status='approved'
BEGIN
 INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,after_json,request_id)
 SELECT lower(hex(randomblob(16))),u.id,u.role,'device.first_auto_approved','device',NEW.id,
  json_object('user_id',NEW.user_id,'status',NEW.status,'approved_by',NULL,'reason','first_device'),
  lower(hex(randomblob(16)))
 FROM users u WHERE u.id=NEW.user_id;
END;

-- One-time reset codes. The code itself is never stored, only its SHA-256 hash.
CREATE TABLE IF NOT EXISTS password_reset_codes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  code_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  request_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_password_reset_codes_user ON password_reset_codes(user_id,created_at DESC);
