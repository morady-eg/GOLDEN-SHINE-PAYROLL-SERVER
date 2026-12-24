-- Enforce attendance self-review protection at the D1 boundary.
-- A reviewer linked to the attendance beneficiary cannot accept or reject that record.

CREATE TRIGGER IF NOT EXISTS trg_attendance_beneficiary_self_review
BEFORE UPDATE OF status ON attendance_days
WHEN OLD.status='pending_review'
 AND NEW.status IN ('accepted','rejected')
 AND EXISTS(
  SELECT 1 FROM users reviewer
  WHERE reviewer.id=NEW.reviewed_by
   AND reviewer.employee_id=NEW.employee_id
 )
BEGIN SELECT RAISE(ABORT,'SELF_APPROVAL_FORBIDDEN'); END;
