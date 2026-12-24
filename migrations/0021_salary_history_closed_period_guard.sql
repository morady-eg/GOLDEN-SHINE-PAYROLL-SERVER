-- A later salary-history insert must never rewrite the source truth of an
-- existing payroll snapshot or any closed payroll month.
CREATE TRIGGER IF NOT EXISTS trg_salary_history_no_change_to_snapshotted_period
BEFORE INSERT ON employee_salary_history
WHEN EXISTS(
 SELECT 1
 FROM payroll_period_employees pe
 JOIN payroll_periods p ON p.id=pe.payroll_period_id
 WHERE pe.employee_id=NEW.employee_id
  AND NEW.effective_from<=date(p.month_key||'-01','+1 month','-1 day')
)
 OR EXISTS(
 SELECT 1 FROM payroll_periods p
 WHERE p.status='closed'
  AND NEW.effective_from<=date(p.month_key||'-01','+1 month','-1 day')
)
BEGIN SELECT RAISE(ABORT,'SALARY_HISTORY_PERIOD_IMMUTABLE'); END;
