-- Closed payroll periods are terminal. Protect the period's roster and every
-- persisted financial input against direct D1 writes, not only API handlers.
-- Final-pay snapshots additionally freeze source rows for that employee.

CREATE TRIGGER trg_payroll_period_no_reopen
BEFORE UPDATE OF status ON payroll_periods
WHEN OLD.status='closed' AND NEW.status<>'closed'
BEGIN SELECT RAISE(ABORT,'PAYROLL_PERIOD_CLOSED_IMMUTABLE'); END;

CREATE TRIGGER trg_period_roster_closed_insert
BEFORE INSERT ON payroll_period_roster
WHEN EXISTS(SELECT 1 FROM payroll_periods p WHERE p.id=NEW.payroll_period_id AND p.status='closed')
BEGIN SELECT RAISE(ABORT,'PAYROLL_PERIOD_CLOSED_IMMUTABLE'); END;
CREATE TRIGGER trg_period_roster_closed_update
BEFORE UPDATE ON payroll_period_roster
WHEN EXISTS(SELECT 1 FROM payroll_periods p WHERE p.id=OLD.payroll_period_id AND p.status='closed')
 OR EXISTS(SELECT 1 FROM payroll_periods p WHERE p.id=NEW.payroll_period_id AND p.status='closed')
BEGIN SELECT RAISE(ABORT,'PAYROLL_PERIOD_CLOSED_IMMUTABLE'); END;
CREATE TRIGGER trg_period_roster_closed_delete
BEFORE DELETE ON payroll_period_roster
WHEN EXISTS(SELECT 1 FROM payroll_periods p WHERE p.id=OLD.payroll_period_id AND p.status='closed')
BEGIN SELECT RAISE(ABORT,'PAYROLL_PERIOD_CLOSED_IMMUTABLE'); END;

CREATE TRIGGER trg_period_employee_closed_update
BEFORE UPDATE ON payroll_period_employees
WHEN EXISTS(SELECT 1 FROM payroll_periods p WHERE p.id=OLD.payroll_period_id AND p.status='closed')
 OR EXISTS(SELECT 1 FROM payroll_periods p WHERE p.id=NEW.payroll_period_id AND p.status='closed')
BEGIN SELECT RAISE(ABORT,'PAYROLL_PERIOD_CLOSED_IMMUTABLE'); END;
CREATE TRIGGER trg_period_employee_closed_delete
BEFORE DELETE ON payroll_period_employees
WHEN EXISTS(SELECT 1 FROM payroll_periods p WHERE p.id=OLD.payroll_period_id AND p.status='closed')
BEGIN SELECT RAISE(ABORT,'PAYROLL_PERIOD_CLOSED_IMMUTABLE'); END;

CREATE TRIGGER trg_roster_manifest_closed_update
BEFORE UPDATE ON payroll_period_roster_manifests
WHEN EXISTS(SELECT 1 FROM payroll_periods p WHERE p.id=OLD.payroll_period_id AND p.status='closed')
BEGIN SELECT RAISE(ABORT,'PAYROLL_PERIOD_CLOSED_IMMUTABLE'); END;
CREATE TRIGGER trg_roster_manifest_closed_delete
BEFORE DELETE ON payroll_period_roster_manifests
WHEN EXISTS(SELECT 1 FROM payroll_periods p WHERE p.id=OLD.payroll_period_id AND p.status='closed')
BEGIN SELECT RAISE(ABORT,'PAYROLL_PERIOD_CLOSED_IMMUTABLE'); END;

CREATE TRIGGER trg_payroll_day_calc_frozen_update
BEFORE UPDATE ON payroll_day_calculations
WHEN EXISTS(SELECT 1 FROM payroll_periods p WHERE p.id=OLD.payroll_period_id AND p.status='closed')
 OR EXISTS(SELECT 1 FROM payroll_final_pay_snapshots f WHERE f.payroll_period_employee_id=OLD.payroll_period_employee_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_PERIOD_OR_FINAL_PAY_IMMUTABLE'); END;
CREATE TRIGGER trg_payroll_day_calc_frozen_delete
BEFORE DELETE ON payroll_day_calculations
WHEN EXISTS(SELECT 1 FROM payroll_periods p WHERE p.id=OLD.payroll_period_id AND p.status='closed')
 OR EXISTS(SELECT 1 FROM payroll_final_pay_snapshots f WHERE f.payroll_period_employee_id=OLD.payroll_period_employee_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_PERIOD_OR_FINAL_PAY_IMMUTABLE'); END;

CREATE TRIGGER trg_payroll_earnings_frozen_update
BEFORE UPDATE ON payroll_earnings
WHEN EXISTS(SELECT 1 FROM payroll_periods p WHERE p.id=OLD.payroll_period_id AND p.status='closed')
 OR EXISTS(SELECT 1 FROM payroll_final_pay_snapshots f WHERE f.payroll_period_employee_id=OLD.payroll_period_employee_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_PERIOD_OR_FINAL_PAY_IMMUTABLE'); END;
CREATE TRIGGER trg_payroll_earnings_frozen_delete
BEFORE DELETE ON payroll_earnings
WHEN EXISTS(SELECT 1 FROM payroll_periods p WHERE p.id=OLD.payroll_period_id AND p.status='closed')
 OR EXISTS(SELECT 1 FROM payroll_final_pay_snapshots f WHERE f.payroll_period_employee_id=OLD.payroll_period_employee_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_PERIOD_OR_FINAL_PAY_IMMUTABLE'); END;

CREATE TRIGGER trg_lateness_frozen_update
BEFORE UPDATE ON payroll_lateness_reservations
WHEN EXISTS(SELECT 1 FROM payroll_periods p WHERE p.id=OLD.payroll_period_id AND p.status='closed')
 OR EXISTS(SELECT 1 FROM payroll_final_pay_snapshots f WHERE f.payroll_period_employee_id=OLD.payroll_period_employee_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_PERIOD_OR_FINAL_PAY_IMMUTABLE'); END;
CREATE TRIGGER trg_lateness_frozen_delete
BEFORE DELETE ON payroll_lateness_reservations
WHEN EXISTS(SELECT 1 FROM payroll_periods p WHERE p.id=OLD.payroll_period_id AND p.status='closed')
 OR EXISTS(SELECT 1 FROM payroll_final_pay_snapshots f WHERE f.payroll_period_employee_id=OLD.payroll_period_employee_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_PERIOD_OR_FINAL_PAY_IMMUTABLE'); END;

CREATE TRIGGER trg_deduction_frozen_delete
BEFORE DELETE ON deduction_ledger
WHEN EXISTS(SELECT 1 FROM payroll_periods p WHERE p.id=OLD.payroll_period_id AND p.status='closed')
 OR EXISTS(SELECT 1 FROM payroll_final_pay_snapshots f WHERE f.payroll_period_employee_id=OLD.payroll_period_employee_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_PERIOD_OR_FINAL_PAY_IMMUTABLE'); END;
