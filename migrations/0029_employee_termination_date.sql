-- Record the last day of service explicitly. The date is inclusive for payroll.
ALTER TABLE employees ADD COLUMN terminated_at TEXT;

CREATE TRIGGER IF NOT EXISTS trg_employee_termination_state_insert
BEFORE INSERT ON employees
WHEN (NEW.employment_status='terminated' AND NEW.terminated_at IS NULL)
 OR (NEW.employment_status<>'terminated' AND NEW.terminated_at IS NOT NULL)
 OR (NEW.terminated_at IS NOT NULL AND (
  length(NEW.terminated_at)<>10
  OR NEW.terminated_at GLOB '*[^0-9-]*'
  OR substr(NEW.terminated_at,5,1)<>'-'
  OR substr(NEW.terminated_at,8,1)<>'-'
  OR date(NEW.terminated_at) IS NULL
  OR strftime('%Y-%m-%d',julianday(NEW.terminated_at))<>NEW.terminated_at
 ))
 OR (NEW.terminated_at IS NOT NULL AND NEW.hired_at IS NOT NULL AND NEW.terminated_at<NEW.hired_at)
BEGIN SELECT RAISE(ABORT,'EMPLOYEE_TERMINATION_DATE_INVALID'); END;

CREATE TRIGGER IF NOT EXISTS trg_employee_termination_state_update
BEFORE UPDATE OF employment_status,terminated_at,hired_at ON employees
WHEN (NEW.employment_status='terminated' AND NEW.terminated_at IS NULL)
 OR (NEW.employment_status<>'terminated' AND NEW.terminated_at IS NOT NULL)
 OR (NEW.terminated_at IS NOT NULL AND (
  length(NEW.terminated_at)<>10
  OR NEW.terminated_at GLOB '*[^0-9-]*'
  OR substr(NEW.terminated_at,5,1)<>'-'
  OR substr(NEW.terminated_at,8,1)<>'-'
  OR date(NEW.terminated_at) IS NULL
  OR strftime('%Y-%m-%d',julianday(NEW.terminated_at))<>NEW.terminated_at
 ))
 OR (NEW.terminated_at IS NOT NULL AND NEW.hired_at IS NOT NULL AND NEW.terminated_at<NEW.hired_at)
 OR (NEW.terminated_at IS NOT NULL AND EXISTS(SELECT 1 FROM attendance_days a WHERE a.employee_id=OLD.id AND a.work_date>NEW.terminated_at))
BEGIN SELECT RAISE(ABORT,'EMPLOYEE_TERMINATION_DATE_INVALID'); END;

-- Once any payroll snapshot exists, its employment window is frozen as well.
CREATE TRIGGER IF NOT EXISTS trg_employee_termination_date_immutable_after_snapshot
BEFORE UPDATE OF terminated_at ON employees
WHEN NEW.terminated_at IS NOT OLD.terminated_at
 AND EXISTS(SELECT 1 FROM payroll_period_employees WHERE employee_id=OLD.id)
BEGIN SELECT RAISE(ABORT,'EMPLOYEE_TERMINATION_DATE_IMMUTABLE_AFTER_PAYROLL_SNAPSHOT'); END;


-- Existing terminated employees have no provable end date after this migration;
-- they must be updated with an explicit inclusive last-service date before payroll.
CREATE TRIGGER IF NOT EXISTS trg_legacy_terminated_employee_requires_end_date
BEFORE UPDATE OF employment_status,terminated_at ON employees
WHEN NEW.employment_status='terminated' AND NEW.terminated_at IS NULL
BEGIN SELECT RAISE(ABORT,'EMPLOYEE_TERMINATION_DATE_REQUIRED'); END;

CREATE TRIGGER IF NOT EXISTS trg_attendance_not_after_termination_insert
BEFORE INSERT ON attendance_days
WHEN EXISTS(SELECT 1 FROM employees e WHERE e.id=NEW.employee_id
 AND e.terminated_at IS NOT NULL AND NEW.work_date>e.terminated_at)
BEGIN SELECT RAISE(ABORT,'ATTENDANCE_AFTER_TERMINATION'); END;

CREATE TRIGGER IF NOT EXISTS trg_attendance_not_after_termination_update
BEFORE UPDATE OF employee_id,work_date ON attendance_days
WHEN EXISTS(SELECT 1 FROM employees e WHERE e.id=NEW.employee_id
 AND e.terminated_at IS NOT NULL AND NEW.work_date>e.terminated_at)
BEGIN SELECT RAISE(ABORT,'ATTENDANCE_AFTER_TERMINATION'); END;

-- Snapshot must carry the same service end date as the canonical employee row.
DROP TRIGGER IF EXISTS trg_payroll_snapshot_salary_source_guard;
CREATE TRIGGER trg_payroll_snapshot_salary_source_guard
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
 JOIN employee_salary_history h
  ON h.employee_id=NEW.employee_id
 AND h.effective_from<=date(p.month_key||'-01','+1 month','-1 day')
 JOIN users actor ON actor.id=NEW.created_by_user_id
 WHERE p.id=NEW.payroll_period_id AND p.status='open'
  AND actor.role='ops_manager' AND actor.is_active=1
  AND e.hired_at IS NOT NULL AND date(substr(e.hired_at,1,10)) IS NOT NULL
  AND (e.employment_status<>'terminated' OR e.terminated_at IS NOT NULL)
  AND (e.terminated_at IS NULL OR e.terminated_at>=p.month_key||'-01')
  AND h.effective_from>=date(substr(e.hired_at,1,10))
  AND h.id=NEW.salary_source_version
  AND h.monthly_salary_piasters=NEW.base_salary_piasters
  AND h.effective_from=(
   SELECT MAX(h2.effective_from) FROM employee_salary_history h2
   WHERE h2.employee_id=NEW.employee_id
    AND h2.effective_from<=date(p.month_key||'-01','+1 month','-1 day')
  )
  AND json_extract(NEW.salary_snapshot_json,'$.month_key')=p.month_key
  AND json_extract(NEW.salary_snapshot_json,'$.salary_history_id')=h.id
  AND json_extract(NEW.salary_snapshot_json,'$.monthly_salary_piasters')=h.monthly_salary_piasters
  AND json_extract(NEW.salary_snapshot_json,'$.calculation_version')='salary-snapshot-v1'
  AND json_extract(NEW.salary_snapshot_json,'$.proration')='none'
  AND json_extract(NEW.salary_snapshot_json,'$.terminated_at') IS e.terminated_at
)
BEGIN SELECT RAISE(ABORT,'PAYROLL_SNAPSHOT_SALARY_SOURCE_INVALID'); END;
