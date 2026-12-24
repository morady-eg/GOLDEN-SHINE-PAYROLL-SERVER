-- Once closed, the period record itself is historical evidence and must not be editable.
-- The open -> closed transition remains available to the guarded close operation.
CREATE TRIGGER trg_payroll_period_closed_row_immutable
BEFORE UPDATE ON payroll_periods
WHEN OLD.status='closed'
BEGIN SELECT RAISE(ABORT,'PAYROLL_PERIOD_CLOSED_IMMUTABLE'); END;

-- A closed period is retained as the permanent payroll record.
CREATE TRIGGER trg_payroll_period_closed_no_delete
BEFORE DELETE ON payroll_periods
WHEN OLD.status='closed'
BEGIN SELECT RAISE(ABORT,'PAYROLL_PERIOD_CLOSED_IMMUTABLE'); END;
