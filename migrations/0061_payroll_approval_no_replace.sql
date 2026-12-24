-- INSERT OR REPLACE must not bypass one-time payroll approval immutability.
CREATE TRIGGER IF NOT EXISTS trg_payroll_period_approval_no_reinsert
BEFORE INSERT ON payroll_period_approvals
WHEN EXISTS(
 SELECT 1 FROM payroll_period_approvals a
 WHERE a.id=NEW.id OR a.payroll_period_id=NEW.payroll_period_id
)
BEGIN SELECT RAISE(ABORT,'PAYROLL_APPROVAL_IMMUTABLE'); END;
