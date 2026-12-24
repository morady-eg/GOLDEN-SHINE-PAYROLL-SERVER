-- Close guards for late-created rows: no new period-linked payroll inputs,
-- roster members, or calculations may be attached after a period is closed.

CREATE TRIGGER trg_period_employee_closed_insert
BEFORE INSERT ON payroll_period_employees
WHEN EXISTS(SELECT 1 FROM payroll_periods p WHERE p.id=NEW.payroll_period_id AND p.status='closed')
BEGIN SELECT RAISE(ABORT,'PAYROLL_PERIOD_CLOSED_IMMUTABLE'); END;

CREATE TRIGGER trg_roster_manifest_closed_insert
BEFORE INSERT ON payroll_period_roster_manifests
WHEN EXISTS(SELECT 1 FROM payroll_periods p WHERE p.id=NEW.payroll_period_id AND p.status='closed')
BEGIN SELECT RAISE(ABORT,'PAYROLL_PERIOD_CLOSED_IMMUTABLE'); END;

CREATE TRIGGER trg_payroll_day_calc_closed_insert
BEFORE INSERT ON payroll_day_calculations
WHEN EXISTS(SELECT 1 FROM payroll_periods p WHERE p.id=NEW.payroll_period_id AND p.status='closed')
BEGIN SELECT RAISE(ABORT,'PAYROLL_PERIOD_CLOSED_IMMUTABLE'); END;

CREATE TRIGGER trg_payroll_earnings_closed_insert
BEFORE INSERT ON payroll_earnings
WHEN EXISTS(SELECT 1 FROM payroll_periods p WHERE p.id=NEW.payroll_period_id AND p.status='closed')
BEGIN SELECT RAISE(ABORT,'PAYROLL_PERIOD_CLOSED_IMMUTABLE'); END;

CREATE TRIGGER trg_lateness_closed_insert
BEFORE INSERT ON payroll_lateness_reservations
WHEN EXISTS(SELECT 1 FROM payroll_periods p WHERE p.id=NEW.payroll_period_id AND p.status='closed')
BEGIN SELECT RAISE(ABORT,'PAYROLL_PERIOD_CLOSED_IMMUTABLE'); END;
