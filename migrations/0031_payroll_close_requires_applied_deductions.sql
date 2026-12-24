-- Do not close a period while any financially approved deduction is still unapplied.
-- Pending states retain the legacy close-trigger error; this guard covers approved only.
CREATE TRIGGER trg_payroll_period_close_requires_applied_deductions
BEFORE UPDATE OF status ON payroll_periods
WHEN NEW.status='closed'
 AND EXISTS(
  SELECT 1 FROM deduction_ledger d
  WHERE d.payroll_period_id=OLD.id AND d.status='approved'
 )
BEGIN SELECT RAISE(ABORT,'PAYROLL_APPROVED_DEDUCTIONS_NOT_APPLIED'); END;
