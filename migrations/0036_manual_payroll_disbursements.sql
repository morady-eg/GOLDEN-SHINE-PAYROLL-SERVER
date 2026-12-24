-- Manual full-payroll disbursement recording. Actual cash/bank transfer happens outside this system.
-- Ops records the handover after it has happened; the amount is derived from the immutable final-pay snapshot.
PRAGMA foreign_keys = ON;

CREATE TABLE payroll_manual_disbursements (
 id TEXT PRIMARY KEY,
 final_pay_snapshot_id TEXT NOT NULL UNIQUE REFERENCES payroll_final_pay_snapshots(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 payroll_period_id TEXT NOT NULL REFERENCES payroll_periods(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 payroll_period_employee_id TEXT NOT NULL REFERENCES payroll_period_employees(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 employee_id TEXT NOT NULL REFERENCES employees(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 amount_piasters INTEGER NOT NULL CHECK(typeof(amount_piasters)='integer' AND amount_piasters>0),
 paid_at TEXT NOT NULL,
 recorded_by_user_id TEXT NOT NULL REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 request_id TEXT NOT NULL CHECK(length(trim(request_id))>=8),
 recorded_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(payroll_period_employee_id),
 FOREIGN KEY(payroll_period_employee_id,employee_id,payroll_period_id)
  REFERENCES payroll_period_employees(id,employee_id,payroll_period_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX idx_manual_disbursements_period_employee
 ON payroll_manual_disbursements(payroll_period_id,employee_id);

CREATE TRIGGER trg_manual_disbursement_insert_guard
BEFORE INSERT ON payroll_manual_disbursements
WHEN NOT EXISTS(
 SELECT 1 FROM payroll_final_pay_snapshots f
 WHERE f.id=NEW.final_pay_snapshot_id
  AND f.payroll_period_id=NEW.payroll_period_id
  AND f.payroll_period_employee_id=NEW.payroll_period_employee_id
  AND f.employee_id=NEW.employee_id
  AND f.net_pay_piasters=NEW.amount_piasters
  AND f.net_pay_piasters>0
)
 OR NOT EXISTS(
  SELECT 1 FROM users u
  WHERE u.id=NEW.recorded_by_user_id AND u.role='ops_manager' AND u.is_active=1
 )
 OR EXISTS(
  SELECT 1 FROM users u
  WHERE u.id=NEW.recorded_by_user_id AND u.employee_id=NEW.employee_id
 )
BEGIN SELECT RAISE(ABORT,'MANUAL_DISBURSEMENT_SOURCE_ACTOR_OR_AMOUNT_INVALID'); END;

CREATE TRIGGER trg_manual_disbursement_audit
AFTER INSERT ON payroll_manual_disbursements
BEGIN
 INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,after_json,request_id)
 SELECT lower(hex(randomblob(16))),NEW.recorded_by_user_id,u.role,'payroll.manual_disbursement.recorded',
  'payroll_manual_disbursements',NEW.id,
  json_object('employee_id',NEW.employee_id,'payroll_period_id',NEW.payroll_period_id,
   'final_pay_snapshot_id',NEW.final_pay_snapshot_id,'amount_piasters',NEW.amount_piasters,
   'paid_at',NEW.paid_at),NEW.request_id
 FROM users u WHERE u.id=NEW.recorded_by_user_id;
END;

CREATE TRIGGER trg_manual_disbursement_no_update
BEFORE UPDATE ON payroll_manual_disbursements
BEGIN SELECT RAISE(ABORT,'MANUAL_DISBURSEMENT_IMMUTABLE'); END;

CREATE TRIGGER trg_manual_disbursement_no_delete
BEFORE DELETE ON payroll_manual_disbursements
BEGIN SELECT RAISE(ABORT,'MANUAL_DISBURSEMENT_IMMUTABLE'); END;
