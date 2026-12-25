-- Enforce the same review requirements at D1 as the Worker and make the
-- review audit event part of the status transition transaction.

CREATE TRIGGER IF NOT EXISTS trg_attendance_review_decision_metadata_guard
BEFORE UPDATE OF status ON attendance_days
WHEN OLD.status='pending_review'
 AND NEW.status IN ('accepted','rejected')
 AND (
  NEW.reviewed_by IS NULL
  OR NEW.reviewed_at IS NULL
  OR NEW.updated_at IS OLD.updated_at
  OR NEW.updated_at IS NOT NEW.reviewed_at
  OR (NEW.status='accepted' AND (NEW.clock_in_at IS NULL OR NEW.clock_out_at IS NULL))
  OR (NEW.review_reason IS NOT NULL AND length(trim(NEW.review_reason))>240)
  OR (NEW.status='rejected' AND length(trim(COALESCE(NEW.review_reason,'')))<3)
 )
BEGIN SELECT RAISE(ABORT,'ATTENDANCE_REVIEW_METADATA_INVALID'); END;

CREATE TRIGGER IF NOT EXISTS trg_attendance_review_decision_audit
AFTER UPDATE OF status ON attendance_days
WHEN OLD.status='pending_review' AND NEW.status IN ('accepted','rejected')
BEGIN
 INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,before_json,after_json,reason,request_id)
 SELECT
  lower(hex(randomblob(16))),
  NEW.reviewed_by,
  u.role,
  CASE NEW.status WHEN 'accepted' THEN 'attendance.accept' ELSE 'attendance.reject' END,
  'attendance',
  NEW.id,
  json_object('status',OLD.status),
  json_object('status',NEW.status,'reason',NEW.review_reason),
  NEW.review_reason,
  NEW.id||':review'
 FROM users u WHERE u.id=NEW.reviewed_by;
END;
