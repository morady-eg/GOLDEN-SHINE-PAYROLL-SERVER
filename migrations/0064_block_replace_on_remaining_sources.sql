-- Complete the REPLACE protection for the remaining append-only source ledgers.
-- These tables already reject UPDATE/DELETE; this closes SQLite's REPLACE path.
CREATE TRIGGER IF NOT EXISTS trg_salary_history_no_reinsert
BEFORE INSERT ON employee_salary_history
WHEN EXISTS(
 SELECT 1 FROM employee_salary_history h
 WHERE h.id=NEW.id OR (h.employee_id=NEW.employee_id AND h.effective_from=NEW.effective_from)
)
BEGIN SELECT RAISE(ABORT,'SALARY_HISTORY_IMMUTABLE'); END;

CREATE TRIGGER IF NOT EXISTS trg_shift_assignment_no_reinsert
BEFORE INSERT ON employee_shift_assignments
WHEN EXISTS(SELECT 1 FROM employee_shift_assignments a WHERE a.id=NEW.id OR (a.employee_id=NEW.employee_id AND a.effective_from=NEW.effective_from))
BEGIN SELECT RAISE(ABORT,'SHIFT_ASSIGNMENT_IMMUTABLE'); END;

CREATE TRIGGER IF NOT EXISTS trg_shift_assignment_closure_no_reinsert
BEFORE INSERT ON employee_shift_assignment_closures
WHEN EXISTS(SELECT 1 FROM employee_shift_assignment_closures c WHERE c.assignment_id=NEW.assignment_id)
BEGIN SELECT RAISE(ABORT,'SHIFT_ASSIGNMENT_CLOSURE_IMMUTABLE'); END;

CREATE TRIGGER IF NOT EXISTS trg_weekly_rest_schedule_no_reinsert
BEFORE INSERT ON employee_weekly_rest_schedules
WHEN EXISTS(
 SELECT 1 FROM employee_weekly_rest_schedules s
 WHERE s.id=NEW.id OR (s.employee_id=NEW.employee_id AND s.effective_from=NEW.effective_from)
)
BEGIN SELECT RAISE(ABORT,'WEEKLY_REST_SCHEDULE_IMMUTABLE'); END;

CREATE TRIGGER IF NOT EXISTS trg_expense_source_no_reinsert
BEFORE INSERT ON expense_requests
WHEN EXISTS(SELECT 1 FROM expense_requests e WHERE e.id=NEW.id OR e.request_id=NEW.request_id)
BEGIN SELECT RAISE(ABORT,'EXPENSE_SOURCE_IMMUTABLE'); END;

CREATE TRIGGER IF NOT EXISTS trg_penalty_rule_no_reinsert
BEFORE INSERT ON penalty_rules
WHEN EXISTS(
 SELECT 1 FROM penalty_rules r
 WHERE r.id=NEW.id OR (r.rule_code=NEW.rule_code AND r.version=NEW.version)
)
BEGIN SELECT RAISE(ABORT,'PENALTY_RULE_IMMUTABLE'); END;

CREATE TRIGGER IF NOT EXISTS trg_extra_shift_catalog_no_reinsert
BEFORE INSERT ON extra_shift_catalog
WHEN EXISTS(SELECT 1 FROM extra_shift_catalog c WHERE c.id=NEW.id OR c.code=NEW.code)
BEGIN SELECT RAISE(ABORT,'EXTRA_SHIFT_CATALOG_IMMUTABLE'); END;

CREATE TRIGGER IF NOT EXISTS trg_extra_shift_price_no_reinsert
BEFORE INSERT ON extra_shift_prices
WHEN EXISTS(SELECT 1 FROM extra_shift_prices p WHERE p.id=NEW.id OR (p.catalog_id=NEW.catalog_id AND p.effective_from=NEW.effective_from))
BEGIN SELECT RAISE(ABORT,'EXTRA_SHIFT_PRICE_IMMUTABLE'); END;

CREATE TRIGGER IF NOT EXISTS trg_bonus_award_no_reinsert
BEFORE INSERT ON bonus_awards
WHEN EXISTS(
 SELECT 1 FROM bonus_awards b
 WHERE b.id=NEW.id OR b.request_id=NEW.request_id
)
BEGIN SELECT RAISE(ABORT,'BONUS_AWARD_IMMUTABLE'); END;

CREATE TRIGGER IF NOT EXISTS trg_payroll_roster_no_reinsert
BEFORE INSERT ON payroll_period_roster
WHEN EXISTS(
 SELECT 1 FROM payroll_period_roster r
 WHERE r.payroll_period_id=NEW.payroll_period_id AND r.employee_id=NEW.employee_id
)
BEGIN SELECT RAISE(ABORT,'PAYROLL_ROSTER_IMMUTABLE'); END;
