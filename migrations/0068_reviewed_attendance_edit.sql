-- Ops may correct a day that was already reviewed, while the month is still open and has no
-- calculation for that employee. Everything else 0054 froze stays frozen: the identity of the row
-- never changes, and a month that has been calculated or closed refuses the update outright.
--
-- The reviewer recorded on the row is whoever decided it last: an edit that accepts or rejects
-- sets it to the ops user making the edit, and an edit that sends the day back to review clears it,
-- so the row is honestly unreviewed again. The handler enforces that consistency; this migration
-- only narrows the freeze to the money boundary.

DROP TRIGGER IF EXISTS trg_attendance_reviewed_row_no_update;

CREATE TRIGGER trg_attendance_reviewed_row_no_update
BEFORE UPDATE ON attendance_days
WHEN (OLD.reviewed_by IS NOT NULL OR OLD.reviewed_at IS NOT NULL)
 AND (
  NEW.id<>OLD.id
  OR NEW.employee_id<>OLD.employee_id
  OR NEW.work_date<>OLD.work_date
  OR NEW.shift_id<>OLD.shift_id
  OR NEW.created_at<>OLD.created_at
  OR EXISTS(SELECT 1 FROM payroll_periods p WHERE p.month_key=substr(OLD.work_date,1,7) AND p.status<>'open')
  OR EXISTS(
   SELECT 1 FROM payroll_day_calculations c
   JOIN payroll_periods p ON p.id=c.payroll_period_id
   WHERE p.month_key=substr(OLD.work_date,1,7) AND c.employee_id=OLD.employee_id
  )
  -- A reviewed row only changes as a fresh decision (the review time is restated and equals the
  -- update time) or a fresh un-review. Anything else is a silent mutation of a reviewed row.
  OR NOT (
   (NEW.updated_at IS NEW.reviewed_at AND NEW.reviewed_at IS NOT OLD.reviewed_at)
   OR (NEW.status='pending_review' AND NEW.reviewed_by IS NULL AND NEW.reviewed_at IS NULL AND NEW.updated_at IS NOT OLD.updated_at)
  )
 )
BEGIN SELECT RAISE(ABORT,'ATTENDANCE_REVIEWED_LOCKED'); END;

DROP TRIGGER IF EXISTS trg_attendance_review_metadata_update_guard;

CREATE TRIGGER trg_attendance_review_metadata_update_guard
BEFORE UPDATE OF reviewed_by,reviewed_at ON attendance_days
WHEN (NEW.reviewed_by IS NOT OLD.reviewed_by OR NEW.reviewed_at IS NOT OLD.reviewed_at)
 AND NOT (
  (NEW.status IN ('accepted','rejected')
   AND NEW.reviewed_by IS NOT NULL
   AND NEW.reviewed_at IS NOT NULL
   AND NEW.updated_at IS NEW.reviewed_at)
  OR (NEW.status='pending_review' AND NEW.reviewed_by IS NULL AND NEW.reviewed_at IS NULL)
 )BEGIN SELECT RAISE(ABORT,'ATTENDANCE_REVIEW_METADATA_FORBIDDEN'); END;

-- 0046 allowed a decision only from pending_review. Ops re-deciding a reviewed day inside an open,
-- uncalculated month is the one exception; every other rule about who may review stays the same.
DROP TRIGGER IF EXISTS trg_attendance_review_actor_identity_guard;

CREATE TRIGGER trg_attendance_review_actor_identity_guard
BEFORE UPDATE OF status,reviewed_by,reviewed_at ON attendance_days
WHEN NEW.status IN ('accepted','rejected') AND (
 NEW.reviewed_by IS NULL
 OR NEW.reviewed_at IS NULL
 OR EXISTS(SELECT 1 FROM users actor_user WHERE actor_user.id=NEW.reviewed_by AND actor_user.employee_id=NEW.employee_id)
 OR NOT EXISTS(
  SELECT 1 FROM users actor_user
  WHERE actor_user.id=NEW.reviewed_by AND actor_user.is_active=1
   AND (
    actor_user.role='ops_manager'
    OR (
     actor_user.role='general_supervisor'
     AND EXISTS(SELECT 1 FROM general_supervisor_identity i WHERE i.supervisor_user_id=actor_user.id AND i.employee_id<>NEW.employee_id)
     AND EXISTS(SELECT 1 FROM general_supervisor_assignments a WHERE a.supervisor_user_id=actor_user.id AND a.employee_id=NEW.employee_id AND a.is_active=1)
    )
   )
 )
 OR (
  OLD.status<>'pending_review'
  AND NOT (
   EXISTS(SELECT 1 FROM users actor_user WHERE actor_user.id=NEW.reviewed_by AND actor_user.role='ops_manager' AND actor_user.is_active=1)
   AND NOT EXISTS(SELECT 1 FROM payroll_periods p WHERE p.month_key=substr(OLD.work_date,1,7) AND p.status<>'open')
   AND NOT EXISTS(
    SELECT 1 FROM payroll_day_calculations c
    JOIN payroll_periods p ON p.id=c.payroll_period_id
    WHERE p.month_key=substr(OLD.work_date,1,7) AND c.employee_id=OLD.employee_id
   )
  )
 )
)
BEGIN SELECT RAISE(ABORT,'ATTENDANCE_REVIEW_ACTOR_OR_SELF_INVALID'); END;
