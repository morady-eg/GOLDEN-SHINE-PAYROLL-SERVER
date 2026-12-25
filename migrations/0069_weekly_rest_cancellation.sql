-- An effective-dated weekly rest schedule row can be cancelled and restored. A cancelled row is
-- skipped by every reader that resolves the effective schedule, so cancelling a rest day actually
-- stops it counting in payroll; restoring it puts it back with its own effective date.
--
-- Both actions are refused once the month the row takes effect in has been calculated or closed:
-- that is the line that protects money.

ALTER TABLE employee_weekly_rest_schedules ADD COLUMN cancelled_at TEXT;
ALTER TABLE employee_weekly_rest_schedules ADD COLUMN cancelled_by_user_id TEXT REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT;

-- 0024 and 0062 froze the schedule rows: the only update they allowed was the deletion stamp.
-- A cancellation is the second allowed update, and only through the columns and the money guard
-- below; everything else about a row is still immutable.
DROP TRIGGER IF EXISTS trg_employee_weekly_rest_schedule_no_update;
DROP TRIGGER IF EXISTS trg_employee_weekly_rest_schedule_update_guard;

CREATE TRIGGER trg_employee_weekly_rest_schedule_no_update
BEFORE UPDATE ON employee_weekly_rest_schedules
WHEN NOT (
 NEW.id IS OLD.id
 AND NEW.employee_id IS OLD.employee_id
 AND NEW.day_of_week IS OLD.day_of_week
 AND NEW.effective_from IS OLD.effective_from
 AND NEW.created_by_user_id IS OLD.created_by_user_id
 AND NEW.request_id IS OLD.request_id
 AND NEW.created_at IS OLD.created_at
)
BEGIN SELECT RAISE(ABORT,'WEEKLY_REST_SCHEDULE_IMMUTABLE'); END;

CREATE TRIGGER trg_employee_weekly_rest_schedule_update_guard
BEFORE UPDATE ON employee_weekly_rest_schedules
WHEN NOT (
 (
  OLD.deletion_requested_by_user_id IS NULL
  AND NEW.deletion_requested_by_user_id IS NOT NULL
  AND NEW.deletion_request_id IS NOT NULL
  AND length(trim(NEW.deletion_request_id))>=8
  AND EXISTS(SELECT 1 FROM users u WHERE u.id=NEW.deletion_requested_by_user_id AND u.role='ops_manager' AND u.is_active=1)
  AND NOT EXISTS(
   SELECT 1 FROM payroll_period_employees pe
   JOIN payroll_periods p ON p.id=pe.payroll_period_id
   WHERE pe.employee_id=OLD.employee_id AND OLD.effective_from<=date(p.month_key||'-01','+1 month','-1 day')
  )
  AND NOT EXISTS(
   SELECT 1 FROM weekly_rest_requests w
   WHERE w.employee_id=OLD.employee_id AND w.rest_date>=OLD.effective_from
    AND w.status IN ('pending_ops','approved')
    AND CAST(strftime('%w',w.rest_date) AS INTEGER)=OLD.day_of_week
  )
  AND (OLD.effective_from>date('now') OR OLD.effective_from=(SELECT MIN(s.effective_from) FROM employee_weekly_rest_schedules s WHERE s.employee_id=OLD.employee_id))
 )
 OR (
  NEW.deletion_requested_by_user_id IS OLD.deletion_requested_by_user_id
  AND NEW.deletion_request_id IS OLD.deletion_request_id
  AND NEW.cancelled_at IS NOT OLD.cancelled_at
 )
)
BEGIN SELECT RAISE(ABORT,'WEEKLY_REST_SCHEDULE_IMMUTABLE'); END;

CREATE TRIGGER IF NOT EXISTS trg_weekly_rest_schedule_cancellation_guard
BEFORE UPDATE OF cancelled_at,cancelled_by_user_id ON employee_weekly_rest_schedules
WHEN (NEW.cancelled_at IS NOT OLD.cancelled_at OR NEW.cancelled_by_user_id IS NOT OLD.cancelled_by_user_id)
 AND (
  NEW.id<>OLD.id
  OR NEW.employee_id<>OLD.employee_id
  OR NEW.day_of_week<>OLD.day_of_week
  OR NEW.effective_from<>OLD.effective_from
  OR NEW.created_by_user_id<>OLD.created_by_user_id
  OR NEW.request_id<>OLD.request_id
  OR NEW.created_at<>OLD.created_at
  OR (NEW.cancelled_at IS NULL) <> (NEW.cancelled_by_user_id IS NULL)
  OR EXISTS(
   SELECT 1 FROM payroll_periods p
   WHERE p.month_key>=substr(OLD.effective_from,1,7) AND p.status<>'open'
  )
  OR EXISTS(
   SELECT 1 FROM payroll_day_calculations c
   JOIN payroll_periods p ON p.id=c.payroll_period_id
   WHERE p.month_key>=substr(OLD.effective_from,1,7) AND c.employee_id=OLD.employee_id
  )
 )
BEGIN SELECT RAISE(ABORT,'WEEKLY_REST_CANCELLATION_LOCKED'); END;
