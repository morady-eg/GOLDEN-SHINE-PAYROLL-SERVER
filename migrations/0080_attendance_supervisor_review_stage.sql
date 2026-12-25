-- A pending punch is reviewed by the general supervisor and decided by ops (roles.md: "approves
-- check-ins under review (final approval ops')"). The handler accepted the supervisor's review as
-- final, so the ops step did not exist and the final.attendance bypass had nothing to bypass.
--
-- The status vocabulary cannot grow a new value: attendance_days.status carries a CHECK constraint
-- and SQLite cannot alter one without rebuilding the table, which would drop every trigger on it
-- (review immutability, payroll guards, manual-attendance source). So the day keeps the status it
-- already has — pending_review — and gains a stage: a supervisor has reviewed it and ops still has to
-- decide. Nothing else changes: payroll counts pending_review as nothing, exactly as it counts this.

ALTER TABLE attendance_days ADD COLUMN review_stage TEXT
  CHECK (review_stage IS NULL OR review_stage IN ('supervisor_reviewed'));

DROP TRIGGER IF EXISTS trg_attendance_review_metadata_update_guard;

CREATE TRIGGER trg_attendance_review_metadata_update_guard
BEFORE UPDATE OF reviewed_by,reviewed_at ON attendance_days
WHEN (NEW.reviewed_by IS NOT OLD.reviewed_by OR NEW.reviewed_at IS NOT OLD.reviewed_at)
 AND NOT (
  -- a decision: accepted or rejected by whoever is entitled to decide
  (NEW.status IN ('accepted','rejected')
   AND NEW.reviewed_by IS NOT NULL
   AND NEW.reviewed_at IS NOT NULL
   AND NEW.updated_at IS NEW.reviewed_at)
  -- a supervisor's review that still waits for ops
  OR (NEW.status='pending_review'
   AND NEW.review_stage='supervisor_reviewed'
   AND NEW.reviewed_by IS NOT NULL
   AND NEW.reviewed_at IS NOT NULL
   AND NEW.updated_at IS NEW.reviewed_at)
  -- the row going back to an unreviewed pending state
  OR (NEW.status='pending_review' AND NEW.reviewed_by IS NULL AND NEW.reviewed_at IS NULL)
 )
BEGIN
 SELECT RAISE(ABORT,'ATTENDANCE_REVIEW_METADATA_FORBIDDEN');
END;
