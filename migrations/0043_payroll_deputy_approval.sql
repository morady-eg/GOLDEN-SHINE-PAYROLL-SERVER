-- A deputy-account approval is required before Ops can close a payroll period.
-- Approval binds the complete immutable final-pay roster to a deterministic digest.
PRAGMA foreign_keys = ON;

CREATE TABLE payroll_period_approvals (
 id TEXT PRIMARY KEY,
 payroll_period_id TEXT NOT NULL UNIQUE REFERENCES payroll_periods(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 approved_by_user_id TEXT NOT NULL REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 snapshot_hash TEXT NOT NULL CHECK(length(snapshot_hash)=64 AND snapshot_hash=lower(snapshot_hash) AND snapshot_hash NOT GLOB '*[^0-9a-f]*'),
 employee_count INTEGER NOT NULL CHECK(typeof(employee_count)='integer' AND employee_count>0),
 gross_total_piasters TEXT NOT NULL CHECK(length(gross_total_piasters)>0 AND gross_total_piasters NOT GLOB '*[^0-9]*'),
 deductions_withheld_total_piasters TEXT NOT NULL CHECK(length(deductions_withheld_total_piasters)>0 AND deductions_withheld_total_piasters NOT GLOB '*[^0-9]*'),
 deductions_uncollected_total_piasters TEXT NOT NULL CHECK(length(deductions_uncollected_total_piasters)>0 AND deductions_uncollected_total_piasters NOT GLOB '*[^0-9]*'),
 net_total_piasters TEXT NOT NULL CHECK(length(net_total_piasters)>0 AND net_total_piasters NOT GLOB '*[^0-9]*'),
 reconciliation_json TEXT NOT NULL CHECK(json_valid(reconciliation_json)),
 request_id TEXT NOT NULL UNIQUE CHECK(length(trim(request_id))>=8),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TRIGGER trg_payroll_approval_insert_guard
BEFORE INSERT ON payroll_period_approvals
WHEN NOT EXISTS(SELECT 1 FROM payroll_periods p WHERE p.id=NEW.payroll_period_id AND p.status='open')
 OR NOT EXISTS(SELECT 1 FROM users u WHERE u.id=NEW.approved_by_user_id AND u.role IN ('deputy_accounts','ops_manager') AND u.is_active=1)
 OR EXISTS(
  SELECT 1 FROM payroll_period_roster r
  JOIN users u ON u.id=NEW.approved_by_user_id AND u.employee_id=r.employee_id
  WHERE r.payroll_period_id=NEW.payroll_period_id
 )
 OR EXISTS(SELECT 1 FROM payroll_periods p WHERE p.id=NEW.payroll_period_id AND p.created_by_user_id=NEW.approved_by_user_id)
 OR EXISTS(SELECT 1 FROM payroll_final_pay_snapshots f WHERE f.payroll_period_id=NEW.payroll_period_id AND f.created_by_user_id=NEW.approved_by_user_id)
 OR json_extract(NEW.reconciliation_json,'$.final_net_pay_ready') IS NOT 1
 OR COALESCE(json_array_length(json_extract(NEW.reconciliation_json,'$.final_net_pay_blockers')),-1)<>0
 OR NOT EXISTS(
  SELECT 1 FROM payroll_period_roster_manifests m
  WHERE m.payroll_period_id=NEW.payroll_period_id
   AND m.roster_employee_count=(SELECT COUNT(*) FROM payroll_period_roster r WHERE r.payroll_period_id=NEW.payroll_period_id)
   AND m.roster_employee_count=NEW.employee_count
 )
 OR (SELECT COUNT(*) FROM payroll_period_employees pe WHERE pe.payroll_period_id=NEW.payroll_period_id)<>NEW.employee_count
 OR EXISTS(SELECT 1 FROM payroll_period_employees pe LEFT JOIN payroll_period_roster r ON r.payroll_period_id=pe.payroll_period_id AND r.employee_id=pe.employee_id WHERE pe.payroll_period_id=NEW.payroll_period_id AND r.employee_id IS NULL)
 OR (SELECT COUNT(*) FROM payroll_final_pay_snapshots f WHERE f.payroll_period_id=NEW.payroll_period_id)<>NEW.employee_count
 OR EXISTS(
  SELECT 1 FROM payroll_period_roster r
  LEFT JOIN payroll_period_employees pe ON pe.payroll_period_id=r.payroll_period_id AND pe.employee_id=r.employee_id
  LEFT JOIN payroll_final_pay_snapshots f ON f.payroll_period_employee_id=pe.id
  WHERE r.payroll_period_id=NEW.payroll_period_id AND f.id IS NULL
 )
 OR EXISTS(SELECT 1 FROM deduction_ledger d WHERE d.payroll_period_id=NEW.payroll_period_id AND d.status IN ('pending_supervisor','pending_ops','approved'))
 OR EXISTS(
  SELECT 1 FROM payroll_period_roster r
  JOIN payroll_period_employees pe ON pe.payroll_period_id=r.payroll_period_id AND pe.employee_id=r.employee_id
  LEFT JOIN payroll_lateness_reservations lr ON lr.payroll_period_employee_id=pe.id
  WHERE r.payroll_period_id=NEW.payroll_period_id AND (lr.id IS NULL OR lr.status<>'ready')
 )
BEGIN SELECT RAISE(ABORT,'PAYROLL_DEPUTY_APPROVAL_PREREQUISITES_INVALID'); END;

CREATE TRIGGER trg_payroll_approval_audit
AFTER INSERT ON payroll_period_approvals
BEGIN
 INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,after_json,request_id)
 SELECT lower(hex(randomblob(16))),NEW.approved_by_user_id,u.role,'payroll.period.approved',
  'payroll_period_approvals',NEW.id,
  json_object('payroll_period_id',NEW.payroll_period_id,'snapshot_hash',NEW.snapshot_hash,
   'employee_count',NEW.employee_count,'gross_total_piasters',NEW.gross_total_piasters,
   'deductions_withheld_total_piasters',NEW.deductions_withheld_total_piasters,
   'deductions_uncollected_total_piasters',NEW.deductions_uncollected_total_piasters,
   'net_total_piasters',NEW.net_total_piasters),NEW.request_id
 FROM users u WHERE u.id=NEW.approved_by_user_id;
END;
CREATE TRIGGER trg_payroll_approval_period_identity_update
BEFORE UPDATE OF month_key,created_by_user_id,request_id ON payroll_periods
WHEN EXISTS(SELECT 1 FROM payroll_period_approvals a WHERE a.payroll_period_id=OLD.id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_APPROVAL_FREEZES_PERIOD'); END;

CREATE TRIGGER trg_payroll_approval_no_update
BEFORE UPDATE ON payroll_period_approvals
BEGIN SELECT RAISE(ABORT,'PAYROLL_APPROVAL_IMMUTABLE'); END;
CREATE TRIGGER trg_payroll_approval_no_delete
BEFORE DELETE ON payroll_period_approvals
BEGIN SELECT RAISE(ABORT,'PAYROLL_APPROVAL_IMMUTABLE'); END;

CREATE TRIGGER trg_payroll_close_requires_deputy_approval
BEFORE UPDATE OF status ON payroll_periods
WHEN NEW.status='closed'
 AND NOT EXISTS(
  SELECT 1 FROM payroll_period_approvals a
  WHERE a.payroll_period_id=OLD.id
   AND a.employee_count=(SELECT COUNT(*) FROM payroll_period_roster r WHERE r.payroll_period_id=OLD.id)
   AND (SELECT COUNT(*) FROM payroll_final_pay_snapshots f WHERE f.payroll_period_id=OLD.id)=a.employee_count
 )
BEGIN SELECT RAISE(ABORT,'PAYROLL_DEPUTY_APPROVAL_REQUIRED'); END;

-- Once approved, freeze the exact set of rows reviewed by the deputy.
CREATE TRIGGER trg_payroll_approval_roster_insert
BEFORE INSERT ON payroll_period_roster
WHEN EXISTS(SELECT 1 FROM payroll_period_approvals a WHERE a.payroll_period_id=NEW.payroll_period_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_APPROVAL_FREEZES_PERIOD'); END;
CREATE TRIGGER trg_payroll_approval_roster_update
BEFORE UPDATE ON payroll_period_roster
WHEN EXISTS(SELECT 1 FROM payroll_period_approvals a WHERE a.payroll_period_id=OLD.payroll_period_id OR a.payroll_period_id=NEW.payroll_period_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_APPROVAL_FREEZES_PERIOD'); END;
CREATE TRIGGER trg_payroll_approval_roster_delete
BEFORE DELETE ON payroll_period_roster
WHEN EXISTS(SELECT 1 FROM payroll_period_approvals a WHERE a.payroll_period_id=OLD.payroll_period_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_APPROVAL_FREEZES_PERIOD'); END;

CREATE TRIGGER trg_payroll_approval_snapshot_insert
BEFORE INSERT ON payroll_final_pay_snapshots
WHEN EXISTS(SELECT 1 FROM payroll_period_approvals a WHERE a.payroll_period_id=NEW.payroll_period_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_APPROVAL_FREEZES_PERIOD'); END;

CREATE TRIGGER trg_payroll_approval_period_employee_insert
BEFORE INSERT ON payroll_period_employees
WHEN EXISTS(SELECT 1 FROM payroll_period_approvals a WHERE a.payroll_period_id=NEW.payroll_period_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_APPROVAL_FREEZES_PERIOD'); END;
CREATE TRIGGER trg_payroll_approval_period_employee_update
BEFORE UPDATE ON payroll_period_employees
WHEN EXISTS(SELECT 1 FROM payroll_period_approvals a WHERE a.payroll_period_id=OLD.payroll_period_id OR a.payroll_period_id=NEW.payroll_period_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_APPROVAL_FREEZES_PERIOD'); END;
CREATE TRIGGER trg_payroll_approval_period_employee_delete
BEFORE DELETE ON payroll_period_employees
WHEN EXISTS(SELECT 1 FROM payroll_period_approvals a WHERE a.payroll_period_id=OLD.payroll_period_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_APPROVAL_FREEZES_PERIOD'); END;

CREATE TRIGGER trg_payroll_approval_day_calc_insert
BEFORE INSERT ON payroll_day_calculations
WHEN EXISTS(SELECT 1 FROM payroll_period_approvals a WHERE a.payroll_period_id=NEW.payroll_period_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_APPROVAL_FREEZES_PERIOD'); END;
CREATE TRIGGER trg_payroll_approval_day_calc_update
BEFORE UPDATE ON payroll_day_calculations
WHEN EXISTS(SELECT 1 FROM payroll_period_approvals a WHERE a.payroll_period_id=OLD.payroll_period_id OR a.payroll_period_id=NEW.payroll_period_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_APPROVAL_FREEZES_PERIOD'); END;
CREATE TRIGGER trg_payroll_approval_day_calc_delete
BEFORE DELETE ON payroll_day_calculations
WHEN EXISTS(SELECT 1 FROM payroll_period_approvals a WHERE a.payroll_period_id=OLD.payroll_period_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_APPROVAL_FREEZES_PERIOD'); END;

CREATE TRIGGER trg_payroll_approval_earning_insert
BEFORE INSERT ON payroll_earnings
WHEN EXISTS(SELECT 1 FROM payroll_period_approvals a WHERE a.payroll_period_id=NEW.payroll_period_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_APPROVAL_FREEZES_PERIOD'); END;
CREATE TRIGGER trg_payroll_approval_earning_update
BEFORE UPDATE ON payroll_earnings
WHEN EXISTS(SELECT 1 FROM payroll_period_approvals a WHERE a.payroll_period_id=OLD.payroll_period_id OR a.payroll_period_id=NEW.payroll_period_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_APPROVAL_FREEZES_PERIOD'); END;
CREATE TRIGGER trg_payroll_approval_earning_delete
BEFORE DELETE ON payroll_earnings
WHEN EXISTS(SELECT 1 FROM payroll_period_approvals a WHERE a.payroll_period_id=OLD.payroll_period_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_APPROVAL_FREEZES_PERIOD'); END;

CREATE TRIGGER trg_payroll_approval_lateness_insert
BEFORE INSERT ON payroll_lateness_reservations
WHEN EXISTS(SELECT 1 FROM payroll_period_approvals a WHERE a.payroll_period_id=NEW.payroll_period_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_APPROVAL_FREEZES_PERIOD'); END;
CREATE TRIGGER trg_payroll_approval_lateness_update
BEFORE UPDATE ON payroll_lateness_reservations
WHEN EXISTS(SELECT 1 FROM payroll_period_approvals a WHERE a.payroll_period_id=OLD.payroll_period_id OR a.payroll_period_id=NEW.payroll_period_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_APPROVAL_FREEZES_PERIOD'); END;
CREATE TRIGGER trg_payroll_approval_lateness_delete
BEFORE DELETE ON payroll_lateness_reservations
WHEN EXISTS(SELECT 1 FROM payroll_period_approvals a WHERE a.payroll_period_id=OLD.payroll_period_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_APPROVAL_FREEZES_PERIOD'); END;

CREATE TRIGGER trg_payroll_approval_deduction_insert
BEFORE INSERT ON deduction_ledger
WHEN EXISTS(SELECT 1 FROM payroll_period_approvals a WHERE a.payroll_period_id=NEW.payroll_period_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_APPROVAL_FREEZES_PERIOD'); END;
CREATE TRIGGER trg_payroll_approval_deduction_update
BEFORE UPDATE ON deduction_ledger
WHEN EXISTS(SELECT 1 FROM payroll_period_approvals a WHERE a.payroll_period_id=OLD.payroll_period_id OR a.payroll_period_id=NEW.payroll_period_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_APPROVAL_FREEZES_PERIOD'); END;
CREATE TRIGGER trg_payroll_approval_deduction_delete
BEFORE DELETE ON deduction_ledger
WHEN EXISTS(SELECT 1 FROM payroll_period_approvals a WHERE a.payroll_period_id=OLD.payroll_period_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_APPROVAL_FREEZES_PERIOD'); END;

CREATE TRIGGER trg_payroll_approval_roster_manifest_insert
BEFORE INSERT ON payroll_period_roster_manifests
WHEN EXISTS(SELECT 1 FROM payroll_period_approvals a WHERE a.payroll_period_id=NEW.payroll_period_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_APPROVAL_FREEZES_PERIOD'); END;
CREATE TRIGGER trg_payroll_approval_roster_manifest_update
BEFORE UPDATE ON payroll_period_roster_manifests
WHEN EXISTS(SELECT 1 FROM payroll_period_approvals a WHERE a.payroll_period_id=OLD.payroll_period_id OR a.payroll_period_id=NEW.payroll_period_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_APPROVAL_FREEZES_PERIOD'); END;
CREATE TRIGGER trg_payroll_approval_roster_manifest_delete
BEFORE DELETE ON payroll_period_roster_manifests
WHEN EXISTS(SELECT 1 FROM payroll_period_approvals a WHERE a.payroll_period_id=OLD.payroll_period_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_APPROVAL_FREEZES_PERIOD'); END;
