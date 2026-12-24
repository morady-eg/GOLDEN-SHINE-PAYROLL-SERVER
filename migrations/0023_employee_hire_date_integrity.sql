CREATE TRIGGER IF NOT EXISTS trg_employee_hire_date_valid_insert
BEFORE INSERT ON employees
WHEN NEW.hired_at IS NOT NULL AND (
 length(NEW.hired_at)<>10
 OR NEW.hired_at GLOB '*[^0-9-]*'
 OR substr(NEW.hired_at,5,1)<>'-'
 OR substr(NEW.hired_at,8,1)<>'-'
 OR date(NEW.hired_at) IS NULL
 OR strftime('%Y-%m-%d',julianday(NEW.hired_at))<>NEW.hired_at
)
BEGIN SELECT RAISE(ABORT,'EMPLOYEE_HIRE_DATE_INVALID'); END;
-- A hire date is payroll source data. Once attendance, salary history,
-- weekly-rest, or payroll snapshots exist, it cannot be rewritten.
CREATE TRIGGER IF NOT EXISTS trg_employee_hire_date_valid_update
BEFORE UPDATE OF hired_at ON employees
WHEN NEW.hired_at IS NOT NULL AND (
 length(NEW.hired_at)<>10
 OR NEW.hired_at GLOB '*[^0-9-]*'
 OR substr(NEW.hired_at,5,1)<>'-'
 OR substr(NEW.hired_at,8,1)<>'-'
 OR date(NEW.hired_at) IS NULL
 OR strftime('%Y-%m-%d',julianday(NEW.hired_at))<>NEW.hired_at
)
BEGIN SELECT RAISE(ABORT,'EMPLOYEE_HIRE_DATE_INVALID'); END;

CREATE TRIGGER IF NOT EXISTS trg_employee_hire_date_immutable_after_history
BEFORE UPDATE OF hired_at ON employees
WHEN NEW.hired_at IS NOT OLD.hired_at AND (
 EXISTS(SELECT 1 FROM employee_salary_history WHERE employee_id=OLD.id)
 OR EXISTS(SELECT 1 FROM payroll_period_employees WHERE employee_id=OLD.id)
 OR EXISTS(SELECT 1 FROM attendance_days WHERE employee_id=OLD.id)
 OR EXISTS(SELECT 1 FROM weekly_rest_requests WHERE employee_id=OLD.id)
 OR EXISTS(SELECT 1 FROM expense_requests WHERE employee_id=OLD.id)
 OR EXISTS(SELECT 1 FROM penalty_requests WHERE employee_id=OLD.id)
)
BEGIN SELECT RAISE(ABORT,'EMPLOYEE_HIRE_DATE_IMMUTABLE'); END;
