-- Final-pay snapshots and earned-pay deduction allocation.
-- All monetary values are integer piastres. Uncollected amounts are informational;
-- they never create debt or automatic carry-forward.
PRAGMA foreign_keys = ON;

CREATE TABLE payroll_final_pay_snapshots (
 id TEXT PRIMARY KEY,
 payroll_period_id TEXT NOT NULL REFERENCES payroll_periods(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 payroll_period_employee_id TEXT NOT NULL REFERENCES payroll_period_employees(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 employee_id TEXT NOT NULL REFERENCES employees(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 base_pay_piasters INTEGER NOT NULL CHECK(typeof(base_pay_piasters)='integer' AND base_pay_piasters>=0),
 earnings_total_piasters INTEGER NOT NULL CHECK(typeof(earnings_total_piasters)='integer' AND earnings_total_piasters>=0),
 gross_entitlement_piasters INTEGER NOT NULL CHECK(typeof(gross_entitlement_piasters)='integer' AND gross_entitlement_piasters>=0),
 deductions_requested_piasters INTEGER NOT NULL CHECK(typeof(deductions_requested_piasters)='integer' AND deductions_requested_piasters>=0),
 deductions_withheld_piasters INTEGER NOT NULL CHECK(typeof(deductions_withheld_piasters)='integer' AND deductions_withheld_piasters>=0),
 deductions_uncollected_piasters INTEGER NOT NULL CHECK(typeof(deductions_uncollected_piasters)='integer' AND deductions_uncollected_piasters>=0),
 net_pay_piasters INTEGER NOT NULL CHECK(typeof(net_pay_piasters)='integer' AND net_pay_piasters>=0),
 source_hash TEXT NOT NULL CHECK(length(source_hash)=64),
 calculation_json TEXT NOT NULL CHECK(json_valid(calculation_json)),
 created_by_user_id TEXT NOT NULL REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 request_id TEXT NOT NULL CHECK(length(trim(request_id))>=8),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(payroll_period_employee_id,employee_id,payroll_period_id)
  REFERENCES payroll_period_employees(id,employee_id,payroll_period_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 UNIQUE(payroll_period_employee_id),
 CHECK(gross_entitlement_piasters=base_pay_piasters+earnings_total_piasters),
 CHECK(net_pay_piasters=gross_entitlement_piasters-deductions_withheld_piasters),
 CHECK(deductions_requested_piasters=deductions_withheld_piasters+deductions_uncollected_piasters)
);
CREATE INDEX idx_final_pay_period_employee ON payroll_final_pay_snapshots(payroll_period_id,employee_id);

CREATE TRIGGER trg_final_pay_insert_guard
BEFORE INSERT ON payroll_final_pay_snapshots
WHEN NOT EXISTS(SELECT 1 FROM payroll_periods p WHERE p.id=NEW.payroll_period_id AND p.status='open')
 OR NOT EXISTS(SELECT 1 FROM users u WHERE u.id=NEW.created_by_user_id AND u.role='ops_manager' AND u.is_active=1)
 OR NOT EXISTS(SELECT 1 FROM payroll_day_calculations c WHERE c.payroll_period_employee_id=NEW.payroll_period_employee_id AND c.payroll_period_id=NEW.payroll_period_id)
 OR NOT EXISTS(SELECT 1 FROM payroll_lateness_reservations r WHERE r.payroll_period_employee_id=NEW.payroll_period_employee_id AND r.status='ready')
 OR EXISTS(SELECT 1 FROM deduction_ledger d WHERE d.payroll_period_employee_id=NEW.payroll_period_employee_id AND d.status IN ('pending_supervisor','pending_ops','approved'))
BEGIN SELECT RAISE(ABORT,'FINAL_PAY_SOURCE_OR_PERIOD_NOT_READY'); END;

CREATE TRIGGER trg_final_pay_audit
AFTER INSERT ON payroll_final_pay_snapshots
BEGIN
 INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,after_json,request_id)
 SELECT lower(hex(randomblob(16))),NEW.created_by_user_id,u.role,'payroll.final_pay.created',
  'payroll_final_pay_snapshots',NEW.id,
  json_object('employee_id',NEW.employee_id,'gross_entitlement_piasters',NEW.gross_entitlement_piasters,
   'deductions_withheld_piasters',NEW.deductions_withheld_piasters,
   'deductions_uncollected_piasters',NEW.deductions_uncollected_piasters,
   'net_pay_piasters',NEW.net_pay_piasters,'source_hash',NEW.source_hash),NEW.request_id
 FROM users u WHERE u.id=NEW.created_by_user_id;
END;
CREATE TRIGGER trg_final_pay_no_update
BEFORE UPDATE ON payroll_final_pay_snapshots
BEGIN SELECT RAISE(ABORT,'PAYROLL_FINAL_PAY_IMMUTABLE'); END;
CREATE TRIGGER trg_final_pay_no_delete
BEFORE DELETE ON payroll_final_pay_snapshots
BEGIN SELECT RAISE(ABORT,'PAYROLL_FINAL_PAY_IMMUTABLE'); END;

-- A final-pay snapshot freezes all financial inputs for that employee.
CREATE TRIGGER trg_deduction_after_final_pay_insert
BEFORE INSERT ON deduction_ledger
WHEN EXISTS(SELECT 1 FROM payroll_final_pay_snapshots f WHERE f.payroll_period_employee_id=NEW.payroll_period_employee_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_FINAL_PAY_ALREADY_SNAPSHOTTED'); END;
CREATE TRIGGER trg_deduction_after_final_pay_update
BEFORE UPDATE ON deduction_ledger
WHEN EXISTS(SELECT 1 FROM payroll_final_pay_snapshots f WHERE f.payroll_period_employee_id=OLD.payroll_period_employee_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_FINAL_PAY_ALREADY_SNAPSHOTTED'); END;
CREATE TRIGGER trg_earning_after_final_pay
BEFORE INSERT ON payroll_earnings
WHEN EXISTS(SELECT 1 FROM payroll_final_pay_snapshots f WHERE f.payroll_period_employee_id=NEW.payroll_period_employee_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_FINAL_PAY_ALREADY_SNAPSHOTTED'); END;
CREATE TRIGGER trg_lateness_after_final_pay
BEFORE INSERT ON payroll_lateness_reservations
WHEN EXISTS(SELECT 1 FROM payroll_final_pay_snapshots f WHERE f.payroll_period_employee_id=NEW.payroll_period_employee_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_FINAL_PAY_ALREADY_SNAPSHOTTED'); END;

-- Replace the old monthly-salary cap: requests may exceed earned pay. The final-pay
-- allocator applies only what is owed by the employer, in the agreed priority order.
DROP TRIGGER IF EXISTS trg_deduction_cap_insert;
DROP TRIGGER IF EXISTS trg_deduction_cap_update;
CREATE TRIGGER trg_deduction_cap_insert
BEFORE INSERT ON deduction_ledger
WHEN NEW.status IN ('pending_supervisor','pending_ops','approved','applied')
 AND NOT EXISTS(SELECT 1 FROM payroll_periods p WHERE p.id=NEW.payroll_period_id AND p.status='open')
BEGIN SELECT RAISE(ABORT,'DEDUCTION_CAP_OR_PERIOD_CLOSED'); END;

CREATE TRIGGER trg_deduction_cap_update
BEFORE UPDATE ON deduction_ledger
WHEN (SELECT status FROM payroll_periods WHERE id=NEW.payroll_period_id)<>'open'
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
  OR OLD.status=NEW.status
 )
 OR NEW.id<>OLD.id
 OR NEW.created_at<>OLD.created_at
 OR NEW.created_by_user_id<>OLD.created_by_user_id
BEGIN SELECT RAISE(ABORT,'DEDUCTION_IMMUTABLE_OR_CAP_OR_PERIOD_CLOSED'); END;

-- The previous fail-closed placeholder is replaced by exact final-pay coverage.
DROP TRIGGER IF EXISTS trg_payroll_period_close_requires_final_pay_engine;
CREATE TRIGGER trg_payroll_period_close_requires_final_pay_engine
BEFORE UPDATE OF status ON payroll_periods
WHEN NEW.status='closed'
 AND NEW.close_request_id IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM deduction_ledger d WHERE d.payroll_period_id=OLD.id AND d.status IN ('pending_supervisor','pending_ops','approved'))
 AND EXISTS(SELECT 1 FROM payroll_period_roster_manifests m WHERE m.payroll_period_id=OLD.id)
 AND (SELECT roster_employee_count FROM payroll_period_roster_manifests WHERE payroll_period_id=OLD.id)
   =(SELECT COUNT(*) FROM payroll_period_roster r WHERE r.payroll_period_id=OLD.id)
 AND NOT EXISTS(
  SELECT 1 FROM payroll_period_roster r
  LEFT JOIN payroll_period_employees pe ON pe.payroll_period_id=r.payroll_period_id AND pe.employee_id=r.employee_id
  LEFT JOIN payroll_day_calculations c ON c.payroll_period_employee_id=pe.id
  WHERE r.payroll_period_id=OLD.id AND (pe.id IS NULL OR c.id IS NULL)
 )
 AND NOT EXISTS(
  SELECT 1 FROM payroll_period_employees pe
  LEFT JOIN payroll_period_roster r ON r.payroll_period_id=pe.payroll_period_id AND r.employee_id=pe.employee_id
  WHERE pe.payroll_period_id=OLD.id AND r.employee_id IS NULL
 )
 AND NOT EXISTS(
  SELECT 1 FROM payroll_period_roster r
  JOIN payroll_period_employees pe ON pe.payroll_period_id=r.payroll_period_id AND pe.employee_id=r.employee_id
  LEFT JOIN payroll_lateness_reservations lr ON lr.payroll_period_employee_id=pe.id
  WHERE r.payroll_period_id=OLD.id AND (lr.id IS NULL OR lr.status<>'ready')
 )
 AND EXISTS(SELECT 1 FROM payroll_period_roster r
  LEFT JOIN payroll_period_employees pe ON pe.payroll_period_id=r.payroll_period_id AND pe.employee_id=r.employee_id
  LEFT JOIN payroll_final_pay_snapshots f ON f.payroll_period_employee_id=pe.id
  WHERE r.payroll_period_id=OLD.id AND f.id IS NULL)
BEGIN SELECT RAISE(ABORT,'PAYROLL_FINAL_PAY_SNAPSHOTS_INCOMPLETE'); END;
