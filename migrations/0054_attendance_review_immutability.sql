-- Attendance review decisions are durable audit records.
-- Ported from branch fix/expense-origin-role-snapshot-20261224 (0047); the reviewer-scope
-- predicate is reconciled to this branch's general-supervisor assignment model.


CREATE TRIGGER IF NOT EXISTS trg_attendance_review_insert_metadata_guard
BEFORE INSERT ON attendance_days
WHEN NEW.reviewed_by IS NOT NULL OR NEW.reviewed_at IS NOT NULL
BEGIN SELECT RAISE(ABORT,'ATTENDANCE_REVIEW_METADATA_FORBIDDEN'); END;

CREATE TRIGGER IF NOT EXISTS trg_attendance_review_transition_guard
BEFORE UPDATE OF status ON attendance_days
WHEN OLD.status='pending_review'
 AND NEW.status<>OLD.status
 AND (
  NEW.status NOT IN ('accepted','rejected')
  OR NEW.reviewed_by IS NULL
  OR NEW.reviewed_at IS NULL
  OR NOT EXISTS(
   SELECT 1 FROM users u
   JOIN employees e ON e.id=NEW.employee_id
   WHERE u.id=NEW.reviewed_by AND u.is_active=1
    AND (
     u.role='ops_manager'
     OR (u.role='general_supervisor'
      AND EXISTS(SELECT 1 FROM general_supervisor_assignments gsa
       WHERE gsa.supervisor_user_id=u.id AND gsa.employee_id=NEW.employee_id AND gsa.is_active=1)
      AND NOT EXISTS(SELECT 1 FROM general_supervisor_identity gsi
       WHERE gsi.supervisor_user_id=u.id AND gsi.employee_id=NEW.employee_id))
    )
  )
 )
BEGIN SELECT RAISE(ABORT,'ATTENDANCE_REVIEW_ACTOR_OR_TRANSITION_INVALID'); END;

CREATE TRIGGER IF NOT EXISTS trg_attendance_review_metadata_update_guard
BEFORE UPDATE OF reviewed_by,reviewed_at ON attendance_days
WHEN (NEW.reviewed_by IS NOT OLD.reviewed_by OR NEW.reviewed_at IS NOT OLD.reviewed_at)
 AND NOT (
  OLD.status='pending_review'
  AND NEW.status IN ('accepted','rejected')
  AND NEW.reviewed_by IS NOT NULL
  AND NEW.reviewed_at IS NOT NULL
 )
BEGIN SELECT RAISE(ABORT,'ATTENDANCE_REVIEW_METADATA_FORBIDDEN'); END;

CREATE TRIGGER IF NOT EXISTS trg_attendance_reviewed_row_no_update
BEFORE UPDATE ON attendance_days
WHEN OLD.reviewed_by IS NOT NULL OR OLD.reviewed_at IS NOT NULL
BEGIN SELECT RAISE(ABORT,'ATTENDANCE_REVIEW_IMMUTABLE'); END;

CREATE TRIGGER IF NOT EXISTS trg_attendance_reviewed_row_no_delete
BEFORE DELETE ON attendance_days
WHEN OLD.reviewed_by IS NOT NULL OR OLD.reviewed_at IS NOT NULL
BEGIN SELECT RAISE(ABORT,'ATTENDANCE_REVIEW_IMMUTABLE'); END;
