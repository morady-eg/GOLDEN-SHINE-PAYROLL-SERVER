-- SQLite REPLACE can remove a conflicting row without invoking DELETE
-- triggers unless recursive triggers are enabled. These records are append-only
-- sources, so reject a duplicate identity before conflict resolution starts.

CREATE TRIGGER IF NOT EXISTS trg_attendance_no_reinsert
BEFORE INSERT ON attendance_days
WHEN EXISTS(
 SELECT 1 FROM attendance_days a
 WHERE a.id=NEW.id OR (a.employee_id=NEW.employee_id AND a.work_date=NEW.work_date)
)
BEGIN SELECT RAISE(ABORT,'ATTENDANCE_RECORD_IMMUTABLE'); END;

CREATE TRIGGER IF NOT EXISTS trg_weekly_rest_request_no_reinsert
BEFORE INSERT ON weekly_rest_requests
WHEN EXISTS(SELECT 1 FROM weekly_rest_requests r WHERE r.id=NEW.id)
BEGIN SELECT RAISE(ABORT,'WEEKLY_REST_REQUEST_IMMUTABLE'); END;

CREATE TRIGGER IF NOT EXISTS trg_extra_shift_request_no_reinsert
BEFORE INSERT ON extra_shift_requests
WHEN EXISTS(SELECT 1 FROM extra_shift_requests x WHERE x.id=NEW.id)
BEGIN SELECT RAISE(ABORT,'EXTRA_SHIFT_REQUEST_IMMUTABLE'); END;

CREATE TRIGGER IF NOT EXISTS trg_penalty_request_no_reinsert
BEFORE INSERT ON penalty_requests
WHEN EXISTS(SELECT 1 FROM penalty_requests p WHERE p.id=NEW.id)
BEGIN SELECT RAISE(ABORT,'PENALTY_SOURCE_IMMUTABLE'); END;

CREATE TRIGGER IF NOT EXISTS trg_payroll_earning_no_reinsert
BEFORE INSERT ON payroll_earnings
WHEN EXISTS(
 SELECT 1 FROM payroll_earnings e
 WHERE e.id=NEW.id OR (e.earning_type=NEW.earning_type AND e.source_id=NEW.source_id)
)
BEGIN SELECT RAISE(ABORT,'PAYROLL_EARNINGS_IMMUTABLE'); END;

CREATE TRIGGER IF NOT EXISTS trg_payroll_day_calculation_no_reinsert
BEFORE INSERT ON payroll_day_calculations
WHEN EXISTS(
 SELECT 1 FROM payroll_day_calculations c
 WHERE c.id=NEW.id OR c.payroll_period_employee_id=NEW.payroll_period_employee_id
)
BEGIN SELECT RAISE(ABORT,'PAYROLL_DAY_CALCULATION_IMMUTABLE'); END;

CREATE TRIGGER IF NOT EXISTS trg_payroll_lateness_reservation_no_reinsert
BEFORE INSERT ON payroll_lateness_reservations
WHEN EXISTS(
 SELECT 1 FROM payroll_lateness_reservations r
 WHERE r.id=NEW.id OR r.payroll_period_employee_id=NEW.payroll_period_employee_id
   OR r.payroll_day_calculation_id=NEW.payroll_day_calculation_id
)
BEGIN SELECT RAISE(ABORT,'PAYROLL_LATENESS_RESERVATION_IMMUTABLE'); END;

CREATE TRIGGER IF NOT EXISTS trg_payroll_final_pay_no_reinsert
BEFORE INSERT ON payroll_final_pay_snapshots
WHEN EXISTS(
 SELECT 1 FROM payroll_final_pay_snapshots f
 WHERE f.id=NEW.id OR f.payroll_period_employee_id=NEW.payroll_period_employee_id
)
BEGIN SELECT RAISE(ABORT,'PAYROLL_FINAL_PAY_IMMUTABLE'); END;

CREATE TRIGGER IF NOT EXISTS trg_payroll_snapshot_no_reinsert
BEFORE INSERT ON payroll_period_employees
WHEN EXISTS(
 SELECT 1 FROM payroll_period_employees pe
 WHERE pe.id=NEW.id OR (pe.payroll_period_id=NEW.payroll_period_id AND pe.employee_id=NEW.employee_id)
)
BEGIN SELECT RAISE(ABORT,'PAYROLL_SNAPSHOT_IMMUTABLE'); END;
