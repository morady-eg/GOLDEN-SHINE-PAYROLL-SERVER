-- Device enrollment and Ops decisions must be validated and audited at D1.
-- Ported from branch fix/expense-origin-role-snapshot-20261224 (0054). The fingerprint
-- format check is reconciled to this branch: identity.ts hashes with base64url SHA-256
-- (43 chars), not lowercase hex, so the guard accepts any base64url/hex digest of at
-- least 40 characters instead of requiring exactly 64 hex characters.
-- The audit trigger is the single source of decision events; Worker code must not
-- insert duplicate rows.

CREATE TRIGGER IF NOT EXISTS trg_device_insert_guard
BEFORE INSERT ON devices
WHEN NEW.status<>'pending'
 OR NEW.approved_by IS NOT NULL
 OR NEW.approved_at IS NOT NULL
 OR NEW.blocked_by IS NOT NULL
 OR NEW.blocked_at IS NOT NULL
 OR length(NEW.device_fingerprint_hash)<40
 OR NEW.device_fingerprint_hash GLOB '*[^A-Za-z0-9_-]*'
 OR NOT EXISTS(SELECT 1 FROM users u WHERE u.id=NEW.user_id AND u.is_active=1)
BEGIN SELECT RAISE(ABORT,'DEVICE_INITIAL_STATE_INVALID'); END;

CREATE TRIGGER IF NOT EXISTS trg_device_request_audit
AFTER INSERT ON devices
BEGIN
 INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,after_json,request_id)
 SELECT lower(hex(randomblob(16))),u.id,u.role,'device.requested','device',NEW.id,
  json_object('user_id',NEW.user_id,'status',NEW.status),NEW.id
 FROM users u WHERE u.id=NEW.user_id;
END;

CREATE TRIGGER IF NOT EXISTS trg_device_decision_guard
BEFORE UPDATE ON devices
WHEN NEW.id IS NOT OLD.id
 OR NEW.user_id IS NOT OLD.user_id
 OR NEW.device_fingerprint_hash IS NOT OLD.device_fingerprint_hash
 OR NEW.created_at IS NOT OLD.created_at
 OR NOT (
  (OLD.status='pending' AND NEW.status='approved'
   AND NEW.approved_by IS NOT NULL AND NEW.approved_at IS NOT NULL
   AND NEW.approved_at IS NOT OLD.approved_at
   AND NEW.blocked_by IS NULL AND NEW.blocked_at IS NULL)
  OR
  (OLD.status IN ('pending','approved') AND NEW.status='blocked'
   AND NEW.blocked_by IS NOT NULL AND NEW.blocked_at IS NOT NULL
   AND NEW.blocked_at IS NOT OLD.blocked_at
   AND NEW.approved_by IS OLD.approved_by AND NEW.approved_at IS OLD.approved_at)
  OR
  (OLD.status='blocked' AND NEW.status='approved'
   AND NEW.approved_by IS NOT NULL AND NEW.approved_at IS NOT NULL
   AND NEW.approved_at IS NOT OLD.approved_at
   AND NEW.blocked_by IS NULL AND NEW.blocked_at IS NULL)
 )
 OR NOT EXISTS(
  SELECT 1 FROM users actor
  WHERE actor.id=CASE WHEN NEW.status='blocked' THEN NEW.blocked_by ELSE NEW.approved_by END
   AND actor.role='ops_manager' AND actor.is_active=1
 )
BEGIN SELECT RAISE(ABORT,'DEVICE_TRANSITION_ACTOR_OR_STATE_INVALID'); END;

CREATE TRIGGER IF NOT EXISTS trg_device_decision_audit
AFTER UPDATE OF status ON devices
WHEN OLD.status<>NEW.status
BEGIN
 INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,before_json,after_json,request_id)
 SELECT lower(hex(randomblob(16))),actor.id,actor.role,
  CASE WHEN NEW.status='blocked' THEN 'device.block'
       WHEN OLD.status='blocked' THEN 'device.unblock'
       ELSE 'device.approve' END,
  'device',NEW.id,
  json_object('status',OLD.status),
  json_object('status',NEW.status,'approved_at',NEW.approved_at,'blocked_at',NEW.blocked_at),
  NEW.id||':'||OLD.status||'>'||NEW.status||':'||COALESCE(NEW.approved_at,NEW.blocked_at)
 FROM users actor
 WHERE actor.id=COALESCE(NEW.blocked_by,NEW.approved_by);
END;
