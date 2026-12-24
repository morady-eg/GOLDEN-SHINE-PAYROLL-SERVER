-- The first salary source may be effective on the hire date (even when entered later),
-- but it cannot predate employment or be created without a canonical hire date.
CREATE TRIGGER IF NOT EXISTS trg_salary_history_first_row_not_before_hire
BEFORE INSERT ON employee_salary_history
WHEN NOT EXISTS(
 SELECT 1 FROM employees e
 WHERE e.id=NEW.employee_id
  AND e.hired_at IS NOT NULL
  AND date(substr(e.hired_at,1,10)) IS NOT NULL
  AND NEW.effective_from>=date(substr(e.hired_at,1,10))
)
BEGIN SELECT RAISE(ABORT,'SALARY_HISTORY_HIRE_DATE_REQUIRED'); END;
