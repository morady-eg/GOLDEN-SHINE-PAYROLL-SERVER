-- Immutable, effective-dated weekly rest-day history.
-- SQLite weekday numbering is used consistently: Sunday=0 ... Saturday=6.
CREATE TABLE IF NOT EXISTS employee_weekly_rest_schedules (
  id TEXT PRIMARY KEY,
  employee_id TEXT NOT NULL REFERENCES employees(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  day_of_week INTEGER NOT NULL CHECK(day_of_week BETWEEN 0 AND 6),
  effective_from TEXT NOT NULL,
  created_by_user_id TEXT NOT NULL REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  request_id TEXT NOT NULL UNIQUE CHECK(length(trim(request_id))>=8),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(employee_id,effective_from),
  CHECK(
    length(effective_from)=10
    AND effective_from GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
    AND date(effective_from) IS NOT NULL
    AND strftime('%Y-%m-%d',julianday(effective_from))=effective_from
  )
);
CREATE INDEX IF NOT EXISTS idx_employee_weekly_rest_effective
 ON employee_weekly_rest_schedules(employee_id,effective_from DESC);

-- A schedule is written only by an active Ops account, for an active employee.
-- First schedule may be backfilled to hire date only if no payroll snapshot
-- exists that it could rewrite. Subsequent changes are forward-only.
CREATE TRIGGER IF NOT EXISTS trg_employee_weekly_rest_schedule_insert_guard
BEFORE INSERT ON employee_weekly_rest_schedules
WHEN NOT EXISTS(
  SELECT 1 FROM users u
  WHERE u.id=NEW.created_by_user_id AND u.role='ops_manager' AND u.is_active=1
)
OR NOT EXISTS(
  SELECT 1 FROM employees e
  WHERE e.id=NEW.employee_id
    AND e.employment_status='active'
    AND e.hired_at IS NOT NULL
    AND NEW.effective_from>=substr(e.hired_at,1,10)
)
OR EXISTS(
  SELECT 1 FROM employee_weekly_rest_schedules s
  WHERE s.employee_id=NEW.employee_id
    AND NEW.effective_from<=s.effective_from
)
OR (
  EXISTS(SELECT 1 FROM employee_weekly_rest_schedules s WHERE s.employee_id=NEW.employee_id)
  AND NEW.effective_from<date('now')
)
OR EXISTS(
  SELECT 1
  FROM payroll_period_employees pe
  JOIN payroll_periods p ON p.id=pe.payroll_period_id
  WHERE pe.employee_id=NEW.employee_id
    AND NEW.effective_from<=date(p.month_key||'-01','+1 month','-1 day')
)
OR EXISTS(
  SELECT 1 FROM attendance_days a
  WHERE a.employee_id=NEW.employee_id AND a.work_date>=NEW.effective_from
)
OR EXISTS(
  SELECT 1 FROM weekly_rest_requests w
  WHERE w.employee_id=NEW.employee_id AND w.rest_date>=NEW.effective_from
)
BEGIN SELECT RAISE(ABORT,'WEEKLY_REST_SCHEDULE_ACTOR_DATE_OR_HISTORY_INVALID'); END;

-- A payroll snapshot must have a schedule effective at the first eligible day.
-- Schedule history is append-only, and later inserts cannot affect a snapshotted
-- period (guard above), so the complete timeline remains reproducible.
CREATE TRIGGER IF NOT EXISTS trg_payroll_snapshot_weekly_rest_schedule_guard
BEFORE INSERT ON payroll_period_employees
WHEN EXISTS(
 SELECT 1 FROM payroll_periods p
 JOIN users actor ON actor.id=NEW.created_by_user_id
 WHERE p.id=NEW.payroll_period_id AND p.status='open'
  AND actor.role='ops_manager' AND actor.is_active=1
)
AND NOT EXISTS(
 SELECT 1
 FROM payroll_periods p
 JOIN employees e ON e.id=NEW.employee_id
 JOIN employee_weekly_rest_schedules s
  ON s.employee_id=e.id
 AND s.effective_from<=CASE
   WHEN substr(e.hired_at,1,10)>p.month_key||'-01' THEN substr(e.hired_at,1,10)
   ELSE p.month_key||'-01'
  END
 WHERE p.id=NEW.payroll_period_id
  AND p.status='open'
  AND s.effective_from=(
   SELECT MAX(s2.effective_from)
   FROM employee_weekly_rest_schedules s2
   WHERE s2.employee_id=e.id
    AND s2.effective_from<=CASE
     WHEN substr(e.hired_at,1,10)>p.month_key||'-01' THEN substr(e.hired_at,1,10)
     ELSE p.month_key||'-01'
    END
  )
)
BEGIN SELECT RAISE(ABORT,'PAYROLL_WEEKLY_REST_SCHEDULE_REQUIRED'); END;

CREATE TRIGGER IF NOT EXISTS trg_employee_weekly_rest_schedule_audit
AFTER INSERT ON employee_weekly_rest_schedules
BEGIN
 INSERT INTO audit_events(
  id,actor_user_id,actor_role,action,target_type,target_id,before_json,after_json,request_id
 )
 SELECT lower(hex(randomblob(16))),NEW.created_by_user_id,u.role,
  'employee.weekly_rest_schedule.created','employee_weekly_rest_schedule',NEW.id,
  (SELECT json_object('day_of_week',s.day_of_week,'effective_from',s.effective_from)
   FROM employee_weekly_rest_schedules s
   WHERE s.employee_id=NEW.employee_id AND s.effective_from<NEW.effective_from
   ORDER BY s.effective_from DESC LIMIT 1),
  json_object('employee_id',NEW.employee_id,'day_of_week',NEW.day_of_week,
              'effective_from',NEW.effective_from,'request_id',NEW.request_id),
  NEW.request_id
 FROM users u WHERE u.id=NEW.created_by_user_id;
END;

CREATE TRIGGER IF NOT EXISTS trg_employee_weekly_rest_schedule_no_update
BEFORE UPDATE ON employee_weekly_rest_schedules
BEGIN SELECT RAISE(ABORT,'WEEKLY_REST_SCHEDULE_IMMUTABLE'); END;
CREATE TRIGGER IF NOT EXISTS trg_employee_weekly_rest_schedule_no_delete
BEFORE DELETE ON employee_weekly_rest_schedules
BEGIN SELECT RAISE(ABORT,'WEEKLY_REST_SCHEDULE_IMMUTABLE'); END;
