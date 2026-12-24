-- Tie every monthly payroll salary snapshot to the canonical salary history.
-- A first salary row effective on the employee's hire date is allowed mid-month:
-- the monthly base remains unchanged and attendance days determine payable days.
-- Any later salary change inside the month fails closed until proration/rounding
-- has a deterministic business rule.
CREATE TRIGGER IF NOT EXISTS trg_payroll_snapshot_midmonth_salary_change
BEFORE INSERT ON payroll_period_employees
WHEN EXISTS(
 SELECT 1
 FROM payroll_periods p
 JOIN users actor ON actor.id=NEW.created_by_user_id
 JOIN employees e ON e.id=NEW.employee_id
 JOIN employee_salary_history h ON h.employee_id=NEW.employee_id
 WHERE p.id=NEW.payroll_period_id
  AND p.status='open'
  AND actor.role='ops_manager'
  AND actor.is_active=1
  AND h.effective_from>p.month_key||'-01'
  AND h.effective_from<=date(p.month_key||'-01','+1 month','-1 day')
  AND NOT(
   h.effective_from=substr(e.hired_at,1,10)
   AND NOT EXISTS(
    SELECT 1 FROM employee_salary_history earlier
    WHERE earlier.employee_id=h.employee_id
     AND earlier.effective_from<h.effective_from
   )
  )
)
BEGIN SELECT RAISE(ABORT,'PAYROLL_SALARY_PRORATION_RULE_REQUIRED'); END;

CREATE TRIGGER IF NOT EXISTS trg_payroll_snapshot_salary_source_guard
BEFORE INSERT ON payroll_period_employees
WHEN EXISTS(
 SELECT 1
 FROM payroll_periods p
 JOIN users actor ON actor.id=NEW.created_by_user_id
 WHERE p.id=NEW.payroll_period_id
  AND p.status='open'
  AND actor.role='ops_manager'
  AND actor.is_active=1
)
AND NOT EXISTS(
 SELECT 1
 FROM payroll_periods p
 JOIN employees e ON e.id=NEW.employee_id
 JOIN employee_salary_history h
  ON h.employee_id=NEW.employee_id
 AND h.effective_from<=date(p.month_key||'-01','+1 month','-1 day')
 JOIN users actor ON actor.id=NEW.created_by_user_id
 WHERE p.id=NEW.payroll_period_id
  AND p.status='open'
  AND actor.role='ops_manager'
  AND actor.is_active=1
  AND h.id=NEW.salary_source_version
  AND h.monthly_salary_piasters=NEW.base_salary_piasters
  AND h.effective_from=(
   SELECT MAX(h2.effective_from)
   FROM employee_salary_history h2
   WHERE h2.employee_id=NEW.employee_id
    AND h2.effective_from<=date(p.month_key||'-01','+1 month','-1 day')
  )
  AND (
   h.effective_from<=p.month_key||'-01'
   OR (
    h.effective_from>p.month_key||'-01'
    AND h.effective_from=substr(e.hired_at,1,10)
    AND NOT EXISTS(
     SELECT 1 FROM employee_salary_history earlier
     WHERE earlier.employee_id=h.employee_id
      AND earlier.effective_from<h.effective_from
    )
   )
  )
  AND json_extract(NEW.salary_snapshot_json,'$.month_key')=p.month_key
  AND json_extract(NEW.salary_snapshot_json,'$.salary_history_id')=h.id
  AND json_extract(NEW.salary_snapshot_json,'$.monthly_salary_piasters')=h.monthly_salary_piasters
  AND json_extract(NEW.salary_snapshot_json,'$.calculation_version')='salary-snapshot-v1'
  AND json_extract(NEW.salary_snapshot_json,'$.proration')='none'
)
BEGIN SELECT RAISE(ABORT,'PAYROLL_SNAPSHOT_SALARY_SOURCE_INVALID'); END;
