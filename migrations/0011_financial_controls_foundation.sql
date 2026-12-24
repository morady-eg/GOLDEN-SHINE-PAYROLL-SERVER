-- Financial control foundation. This migration creates no public financial endpoints.
-- Money is stored as integer piastres. The payroll engine must supply the monthly
-- base-salary snapshot after applying the agreed 30-day salary rules.

CREATE TABLE IF NOT EXISTS payroll_periods (
 id TEXT PRIMARY KEY,
 month_key TEXT NOT NULL UNIQUE CHECK(length(month_key)=7 AND month_key GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]' AND substr(month_key,6,2) BETWEEN '01' AND '12'),
 status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','closed')),
 created_by_user_id TEXT NOT NULL REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 closed_by_user_id TEXT REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 closed_at TEXT,
 CHECK((status='open' AND closed_by_user_id IS NULL AND closed_at IS NULL) OR (status='closed' AND closed_by_user_id IS NOT NULL AND closed_at IS NOT NULL))
);

CREATE TRIGGER IF NOT EXISTS trg_payroll_period_create_ops
BEFORE INSERT ON payroll_periods
WHEN NOT EXISTS(SELECT 1 FROM users u WHERE u.id=NEW.created_by_user_id AND u.role='ops_manager' AND u.is_active=1)
BEGIN SELECT RAISE(ABORT,'PAYROLL_PERIOD_OPS_ONLY'); END;

CREATE TABLE IF NOT EXISTS payroll_period_employees (
 id TEXT PRIMARY KEY,
 payroll_period_id TEXT NOT NULL REFERENCES payroll_periods(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 employee_id TEXT NOT NULL REFERENCES employees(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 base_salary_piasters INTEGER NOT NULL CHECK(typeof(base_salary_piasters)='integer' AND base_salary_piasters>=0),
 salary_snapshot_json TEXT NOT NULL CHECK(json_valid(salary_snapshot_json)),
 salary_source_version TEXT NOT NULL,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(payroll_period_id,employee_id),
 UNIQUE(id,employee_id,payroll_period_id)
);

CREATE TABLE IF NOT EXISTS deduction_ledger (
 id TEXT PRIMARY KEY,
 payroll_period_id TEXT NOT NULL,
 payroll_period_employee_id TEXT NOT NULL,
 employee_id TEXT NOT NULL,
 category TEXT NOT NULL CHECK(category IN ('expense','penalty','lateness')),
 source_type TEXT NOT NULL CHECK(source_type IN ('expense','penalty','attendance')),
 source_id TEXT NOT NULL,
 amount_piasters INTEGER NOT NULL CHECK(typeof(amount_piasters)='integer' AND amount_piasters>0),
 status TEXT NOT NULL CHECK(status IN ('pending_supervisor','pending_ops','approved','applied','rejected','cancelled')),
 created_by_user_id TEXT NOT NULL REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(payroll_period_employee_id,employee_id,payroll_period_id)
  REFERENCES payroll_period_employees(id,employee_id,payroll_period_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 UNIQUE(source_type,source_id,category),
 CHECK((category='expense' AND source_type='expense') OR (category='penalty' AND source_type='penalty') OR (category='lateness' AND source_type='attendance'))
);
CREATE INDEX IF NOT EXISTS idx_deduction_cap
 ON deduction_ledger(payroll_period_employee_id,status);
CREATE INDEX IF NOT EXISTS idx_deduction_employee_period
 ON deduction_ledger(employee_id,payroll_period_id,category,status);

-- Ledger rows must enter through a pending workflow state. Approval/application
-- are transitions, never caller-selected initial states.
CREATE TRIGGER IF NOT EXISTS trg_deduction_initial_state_actor
BEFORE INSERT ON deduction_ledger
WHEN NEW.status NOT IN ('pending_supervisor','pending_ops')
 OR NOT EXISTS (
  SELECT 1 FROM users u
  WHERE u.id=NEW.created_by_user_id AND u.is_active=1
 )
BEGIN SELECT RAISE(ABORT,'DEDUCTION_MUST_START_PENDING_ACTIVE_ACTOR'); END;

-- All financially reserved states consume the cap, including requests awaiting approval.
-- Rejected/cancelled records release their reservation. Applied records remain counted.
CREATE TRIGGER IF NOT EXISTS trg_deduction_period_open_insert
BEFORE INSERT ON deduction_ledger
WHEN NOT EXISTS (SELECT 1 FROM payroll_periods p WHERE p.id=NEW.payroll_period_id AND p.status='open')
BEGIN SELECT RAISE(ABORT,'PAYROLL_PERIOD_CLOSED'); END;

CREATE TRIGGER IF NOT EXISTS trg_deduction_cap_insert
BEFORE INSERT ON deduction_ledger
WHEN NEW.status IN ('pending_supervisor','pending_ops','approved','applied')
 AND (
  NOT EXISTS (
   SELECT 1 FROM payroll_periods p
   WHERE p.id=NEW.payroll_period_id AND p.status='open'
  )
  OR
  (SELECT COALESCE(SUM(d.amount_piasters),0)
   FROM deduction_ledger d
   WHERE d.payroll_period_employee_id=NEW.payroll_period_employee_id
    AND d.status IN ('pending_supervisor','pending_ops','approved','applied'))
   + NEW.amount_piasters
   >
  (SELECT pe.base_salary_piasters FROM payroll_period_employees pe
   WHERE pe.id=NEW.payroll_period_employee_id
    AND pe.employee_id=NEW.employee_id
    AND pe.payroll_period_id=NEW.payroll_period_id)
 )
BEGIN SELECT RAISE(ABORT,'DEDUCTION_CAP_OR_PERIOD_CLOSED'); END;

CREATE TRIGGER IF NOT EXISTS trg_deduction_cap_update
BEFORE UPDATE ON deduction_ledger
WHEN (
  (SELECT status FROM payroll_periods WHERE id=NEW.payroll_period_id)<>'open'
  OR NEW.payroll_period_id<>OLD.payroll_period_id
  OR NEW.payroll_period_employee_id<>OLD.payroll_period_employee_id
  OR NEW.employee_id<>OLD.employee_id
  OR NEW.source_type<>OLD.source_type
  OR NEW.source_id<>OLD.source_id
  OR NEW.category<>OLD.category
  OR NEW.amount_piasters<>OLD.amount_piasters
  OR NOT (
   (OLD.status='pending_supervisor' AND NEW.status IN ('pending_ops','rejected','cancelled'))
   OR (OLD.status='pending_ops' AND NEW.status IN ('approved','rejected','cancelled'))
   OR (OLD.status='approved' AND NEW.status IN ('applied','cancelled'))
   OR (OLD.status=NEW.status)
  )
  OR NEW.id<>OLD.id
  OR NEW.created_at<>OLD.created_at
  OR NEW.created_by_user_id<>OLD.created_by_user_id
  OR (
   NEW.status IN ('pending_supervisor','pending_ops','approved','applied')
   AND (SELECT COALESCE(SUM(d.amount_piasters),0)
        FROM deduction_ledger d
        WHERE d.payroll_period_employee_id=NEW.payroll_period_employee_id
         AND d.id<>OLD.id
         AND d.status IN ('pending_supervisor','pending_ops','approved','applied'))
       + NEW.amount_piasters
       >
       (SELECT pe.base_salary_piasters FROM payroll_period_employees pe
        WHERE pe.id=NEW.payroll_period_employee_id
         AND pe.employee_id=NEW.employee_id
         AND pe.payroll_period_id=NEW.payroll_period_id)
  )
)
BEGIN SELECT RAISE(ABORT,'DEDUCTION_IMMUTABLE_OR_CAP_OR_PERIOD_CLOSED'); END;

CREATE TRIGGER IF NOT EXISTS trg_deduction_no_delete
BEFORE DELETE ON deduction_ledger
BEGIN SELECT RAISE(ABORT,'DEDUCTION_LEDGER_IMMUTABLE'); END;

CREATE TRIGGER IF NOT EXISTS trg_payroll_period_employee_insert_open
BEFORE INSERT ON payroll_period_employees
WHEN NOT EXISTS(SELECT 1 FROM payroll_periods p WHERE p.id=NEW.payroll_period_id AND p.status='open')
BEGIN SELECT RAISE(ABORT,'PAYROLL_PERIOD_CLOSED'); END;

CREATE TRIGGER IF NOT EXISTS trg_payroll_period_close_ops
BEFORE UPDATE ON payroll_periods
WHEN OLD.status<>'open'
 OR NEW.status<>'closed'
 OR NEW.id<>OLD.id
 OR NEW.month_key<>OLD.month_key
 OR NEW.created_by_user_id<>OLD.created_by_user_id
 OR NEW.created_at<>OLD.created_at
 OR NOT EXISTS(SELECT 1 FROM users u WHERE u.id=NEW.closed_by_user_id AND u.role='ops_manager' AND u.is_active=1)
 OR NEW.closed_at IS NULL
 OR EXISTS(SELECT 1 FROM deduction_ledger d WHERE d.payroll_period_id=OLD.id AND d.status IN ('pending_supervisor','pending_ops'))
BEGIN SELECT RAISE(ABORT,'PAYROLL_CLOSE_OPS_ONLY_PENDING_ITEMS_OR_ALREADY_CLOSED'); END;

CREATE TRIGGER IF NOT EXISTS trg_payroll_period_no_delete
BEFORE DELETE ON payroll_periods
BEGIN SELECT RAISE(ABORT,'PAYROLL_PERIOD_IMMUTABLE'); END;

CREATE TRIGGER IF NOT EXISTS trg_payroll_period_employee_no_update
BEFORE UPDATE ON payroll_period_employees
BEGIN SELECT RAISE(ABORT,'PAYROLL_SALARY_SNAPSHOT_IMMUTABLE'); END;
CREATE TRIGGER IF NOT EXISTS trg_payroll_period_employee_no_delete
BEFORE DELETE ON payroll_period_employees
BEGIN SELECT RAISE(ABORT,'PAYROLL_SALARY_SNAPSHOT_IMMUTABLE'); END;
