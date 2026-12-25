-- A weekly-rest schedule row could be created but never removed, so a first schedule
-- entered with the wrong rest day was permanent: the employee could never get a payroll
-- snapshot for that month and was never paid. Removal is now allowed, but only for a row
-- nothing depends on yet.
--
-- A row may be removed only when all of these hold:
--   * no payroll snapshot exists for the employee in any period the row could affect
--   * the row has not produced a rest day that was recorded (no pending or approved
--     weekly-rest request on that weekday at or after the row's effective date)
--   * the row is the employee's first schedule, or it starts in the future, so removing
--     it can only move the effective schedule later, never rewrite days already recorded
-- The removal is a two-step handshake inside one batch: the row is first stamped with the
-- requesting Ops user and request id (that UPDATE may change nothing else), and only a
-- stamped row can be deleted. That keeps the actor attributable in the database, the same
-- way created_by_user_id does for inserts.

ALTER TABLE employee_weekly_rest_schedules ADD COLUMN deletion_requested_by_user_id TEXT REFERENCES users(id);
ALTER TABLE employee_weekly_rest_schedules ADD COLUMN deletion_request_id TEXT;

DROP TRIGGER IF EXISTS trg_employee_weekly_rest_schedule_no_update;
DROP TRIGGER IF EXISTS trg_employee_weekly_rest_schedule_no_delete;

-- The only permitted UPDATE is the deletion stamp: everything else about the row must stay
-- exactly as it was, the actor must be an active Ops account, and the row must still be
-- removable at the moment it is stamped.
CREATE TRIGGER IF NOT EXISTS trg_employee_weekly_rest_schedule_update_guard
BEFORE UPDATE ON employee_weekly_rest_schedules
WHEN NOT (
  OLD.deletion_requested_by_user_id IS NULL
  AND NEW.deletion_requested_by_user_id IS NOT NULL
  AND NEW.deletion_request_id IS NOT NULL
  AND length(trim(NEW.deletion_request_id))>=8
  AND NEW.id IS OLD.id
  AND NEW.employee_id IS OLD.employee_id
  AND NEW.day_of_week IS OLD.day_of_week
  AND NEW.effective_from IS OLD.effective_from
  AND NEW.created_by_user_id IS OLD.created_by_user_id
  AND NEW.created_at IS OLD.created_at
  AND NEW.request_id IS OLD.request_id
  AND EXISTS(
    SELECT 1 FROM users u
    WHERE u.id=NEW.deletion_requested_by_user_id AND u.role='ops_manager' AND u.is_active=1
  )
  AND NOT EXISTS(
    SELECT 1
    FROM payroll_period_employees pe
    JOIN payroll_periods p ON p.id=pe.payroll_period_id
    WHERE pe.employee_id=OLD.employee_id
      AND OLD.effective_from<=date(p.month_key||'-01','+1 month','-1 day')
  )
  AND NOT EXISTS(
    SELECT 1 FROM weekly_rest_requests w
    WHERE w.employee_id=OLD.employee_id
      AND w.rest_date>=OLD.effective_from
      AND w.status IN ('pending_ops','approved')
      AND CAST(strftime('%w',w.rest_date) AS INTEGER)=OLD.day_of_week
  )
  AND (
    OLD.effective_from>date('now')
    OR OLD.effective_from=(
      SELECT MIN(s.effective_from) FROM employee_weekly_rest_schedules s
      WHERE s.employee_id=OLD.employee_id
    )
  )
)
BEGIN SELECT RAISE(ABORT,'WEEKLY_REST_SCHEDULE_IMMUTABLE'); END;

-- A row can only be deleted after that stamp, and the conditions are checked again here so
-- nothing can be removed on the strength of a stale stamp.
CREATE TRIGGER IF NOT EXISTS trg_employee_weekly_rest_schedule_delete_guard
BEFORE DELETE ON employee_weekly_rest_schedules
WHEN OLD.deletion_requested_by_user_id IS NULL
 OR OLD.deletion_request_id IS NULL
 OR NOT EXISTS(
   SELECT 1 FROM users u
   WHERE u.id=OLD.deletion_requested_by_user_id AND u.role='ops_manager' AND u.is_active=1
 )
 OR EXISTS(
   SELECT 1
   FROM payroll_period_employees pe
   JOIN payroll_periods p ON p.id=pe.payroll_period_id
   WHERE pe.employee_id=OLD.employee_id
     AND OLD.effective_from<=date(p.month_key||'-01','+1 month','-1 day')
 )
 OR EXISTS(
   SELECT 1 FROM weekly_rest_requests w
   WHERE w.employee_id=OLD.employee_id
     AND w.rest_date>=OLD.effective_from
     AND w.status IN ('pending_ops','approved')
     AND CAST(strftime('%w',w.rest_date) AS INTEGER)=OLD.day_of_week
 )
 OR NOT (
   OLD.effective_from>date('now')
   OR OLD.effective_from=(
     SELECT MIN(s.effective_from) FROM employee_weekly_rest_schedules s
     WHERE s.employee_id=OLD.employee_id
   )
 )
BEGIN SELECT RAISE(ABORT,'WEEKLY_REST_SCHEDULE_IMMUTABLE'); END;

CREATE TRIGGER IF NOT EXISTS trg_employee_weekly_rest_schedule_delete_audit
AFTER DELETE ON employee_weekly_rest_schedules
BEGIN
 INSERT INTO audit_events(
  id,actor_user_id,actor_role,action,target_type,target_id,before_json,after_json,request_id
 )
 SELECT lower(hex(randomblob(16))),OLD.deletion_requested_by_user_id,u.role,
  'employee.weekly_rest_schedule.deleted','employee_weekly_rest_schedule',OLD.id,
  json_object('employee_id',OLD.employee_id,'day_of_week',OLD.day_of_week,
              'effective_from',OLD.effective_from,'created_by_user_id',OLD.created_by_user_id),
  NULL,
  OLD.deletion_request_id
 FROM users u WHERE u.id=OLD.deletion_requested_by_user_id;
END;
