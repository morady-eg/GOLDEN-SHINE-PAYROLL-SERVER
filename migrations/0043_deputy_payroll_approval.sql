-- Deputy Accounts reviews and approves the completed payroll before Ops closes the month.
-- Approval is a one-time, immutable checkpoint over the frozen roster and final-pay snapshots.
CREATE TABLE IF NOT EXISTS payroll_period_approvals (
 id TEXT PRIMARY KEY,
 payroll_period_id TEXT NOT NULL UNIQUE REFERENCES payroll_periods(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 approved_by_user_id TEXT NOT NULL REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 approved_at TEXT NOT NULL,
 approval_hash TEXT NOT NULL CHECK(length(approval_hash)=64 AND approval_hash=lower(approval_hash) AND approval_hash NOT GLOB '*[^0-9a-f]*'),
 request_id TEXT NOT NULL CHECK(length(trim(request_id))>=8),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TRIGGER IF NOT EXISTS trg_payroll_period_approval_insert_guard
BEFORE INSERT ON payroll_period_approvals
WHEN NOT EXISTS(SELECT 1 FROM payroll_periods p WHERE p.id=NEW.payroll_period_id AND p.status='open')
 OR NOT EXISTS(SELECT 1 FROM users u WHERE u.id=NEW.approved_by_user_id AND u.role='deputy_accounts' AND u.is_active=1)
 OR NOT EXISTS(SELECT 1 FROM payroll_period_roster_manifests m
   WHERE m.payroll_period_id=NEW.payroll_period_id AND m.roster_employee_count>0
    AND m.roster_employee_count=(SELECT COUNT(*) FROM payroll_period_roster r WHERE r.payroll_period_id=NEW.payroll_period_id))
 OR (SELECT COUNT(*) FROM payroll_period_employees pe WHERE pe.payroll_period_id=NEW.payroll_period_id)
    <>(SELECT roster_employee_count FROM payroll_period_roster_manifests WHERE payroll_period_id=NEW.payroll_period_id)
 OR (SELECT COUNT(*) FROM payroll_day_calculations c WHERE c.payroll_period_id=NEW.payroll_period_id)
    <>(SELECT roster_employee_count FROM payroll_period_roster_manifests WHERE payroll_period_id=NEW.payroll_period_id)
 OR (SELECT COUNT(*) FROM payroll_lateness_reservations lr WHERE lr.payroll_period_id=NEW.payroll_period_id AND lr.status='ready')
    <>(SELECT roster_employee_count FROM payroll_period_roster_manifests WHERE payroll_period_id=NEW.payroll_period_id)
 OR (SELECT COUNT(*) FROM payroll_final_pay_snapshots f WHERE f.payroll_period_id=NEW.payroll_period_id)
    <>(SELECT roster_employee_count FROM payroll_period_roster_manifests WHERE payroll_period_id=NEW.payroll_period_id)
 OR EXISTS(SELECT 1 FROM deduction_ledger d WHERE d.payroll_period_id=NEW.payroll_period_id AND d.status IN ('pending_supervisor','pending_ops','approved'))
 OR EXISTS(SELECT 1 FROM extra_shift_requests x WHERE x.payroll_period_id=NEW.payroll_period_id AND x.status IN ('pending_gs','pending_ops'))
 OR EXISTS(SELECT 1 FROM extra_shift_requests x WHERE x.payroll_period_id=NEW.payroll_period_id AND x.status IN ('pending_gs','pending_ops'))
 OR EXISTS(
   SELECT 1 FROM payroll_period_roster r
   LEFT JOIN payroll_period_employees pe ON pe.payroll_period_id=r.payroll_period_id AND pe.employee_id=r.employee_id
   LEFT JOIN payroll_day_calculations c ON c.payroll_period_employee_id=pe.id
   LEFT JOIN payroll_lateness_reservations lr ON lr.payroll_period_employee_id=pe.id AND lr.status='ready'
   LEFT JOIN payroll_final_pay_snapshots f ON f.payroll_period_employee_id=pe.id
   WHERE r.payroll_period_id=NEW.payroll_period_id AND (pe.id IS NULL OR c.id IS NULL OR lr.id IS NULL OR f.id IS NULL)
 )
 OR EXISTS(
   SELECT 1 FROM payroll_period_employees pe LEFT JOIN payroll_period_roster r
    ON r.payroll_period_id=pe.payroll_period_id AND r.employee_id=pe.employee_id
   WHERE pe.payroll_period_id=NEW.payroll_period_id AND r.employee_id IS NULL
 )
BEGIN SELECT RAISE(ABORT,'PAYROLL_DEPUTY_APPROVAL_REQUIREMENTS_NOT_MET'); END;

CREATE TRIGGER IF NOT EXISTS trg_payroll_period_approval_audit
AFTER INSERT ON payroll_period_approvals
BEGIN
 INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,after_json,request_id)
 SELECT lower(hex(randomblob(16))),NEW.approved_by_user_id,u.role,'payroll_period.approved',
  'payroll_periods',NEW.payroll_period_id,
  json_object('approved_at',NEW.approved_at,'approval_hash',NEW.approval_hash),NEW.request_id
 FROM users u WHERE u.id=NEW.approved_by_user_id;
END;

CREATE TRIGGER IF NOT EXISTS trg_payroll_period_approval_no_update
BEFORE UPDATE ON payroll_period_approvals
BEGIN SELECT RAISE(ABORT,'PAYROLL_APPROVAL_IMMUTABLE'); END;
CREATE TRIGGER IF NOT EXISTS trg_payroll_period_approval_no_delete
BEFORE DELETE ON payroll_period_approvals
BEGIN SELECT RAISE(ABORT,'PAYROLL_APPROVAL_IMMUTABLE'); END;

CREATE TRIGGER IF NOT EXISTS trg_payroll_period_close_requires_deputy_approval
BEFORE UPDATE OF status ON payroll_periods
WHEN NEW.status='closed'
 AND NEW.close_request_id IS NOT NULL
 AND EXISTS(SELECT 1 FROM users u WHERE u.id=NEW.closed_by_user_id AND u.role='ops_manager' AND u.is_active=1)
 AND EXISTS(SELECT 1 FROM payroll_period_roster_manifests m
  WHERE m.payroll_period_id=OLD.id AND m.roster_employee_count=(SELECT COUNT(*) FROM payroll_period_roster r WHERE r.payroll_period_id=OLD.id))
 AND NOT EXISTS(SELECT 1 FROM deduction_ledger d WHERE d.payroll_period_id=OLD.id AND d.status IN ('pending_supervisor','pending_ops','approved'))
 AND NOT EXISTS(
  SELECT 1 FROM payroll_period_roster r
  LEFT JOIN payroll_period_employees pe ON pe.payroll_period_id=r.payroll_period_id AND pe.employee_id=r.employee_id
  LEFT JOIN payroll_day_calculations c ON c.payroll_period_employee_id=pe.id
  WHERE r.payroll_period_id=OLD.id AND (pe.id IS NULL OR c.id IS NULL)
 )
 AND NOT EXISTS(
  SELECT 1 FROM payroll_period_employees pe LEFT JOIN payroll_period_roster r
   ON r.payroll_period_id=pe.payroll_period_id AND r.employee_id=pe.employee_id
  WHERE pe.payroll_period_id=OLD.id AND r.employee_id IS NULL
 )
 AND NOT EXISTS(
  SELECT 1 FROM payroll_period_roster r
  JOIN payroll_period_employees pe ON pe.payroll_period_id=r.payroll_period_id AND pe.employee_id=r.employee_id
  LEFT JOIN payroll_lateness_reservations lr ON lr.payroll_period_employee_id=pe.id
  WHERE r.payroll_period_id=OLD.id AND (lr.id IS NULL OR lr.status<>'ready')
 )
 AND NOT EXISTS(
  SELECT 1 FROM payroll_period_roster r
  LEFT JOIN payroll_period_employees pe ON pe.payroll_period_id=r.payroll_period_id AND pe.employee_id=r.employee_id
  LEFT JOIN payroll_final_pay_snapshots f ON f.payroll_period_employee_id=pe.id
  WHERE r.payroll_period_id=OLD.id AND f.id IS NULL
 )
 AND NOT EXISTS(SELECT 1 FROM payroll_period_approvals a
  WHERE a.payroll_period_id=OLD.id AND a.approved_by_user_id<>NEW.closed_by_user_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_DEPUTY_APPROVAL_REQUIRED'); END;

-- Freeze all payroll sources after Deputy Accounts approval.
CREATE TRIGGER IF NOT EXISTS trg_approved_roster_no_insert BEFORE INSERT ON payroll_period_roster
WHEN EXISTS(SELECT 1 FROM payroll_period_approvals WHERE payroll_period_id=NEW.payroll_period_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_APPROVED_IMMUTABLE'); END;
CREATE TRIGGER IF NOT EXISTS trg_approved_roster_no_update BEFORE UPDATE ON payroll_period_roster
WHEN EXISTS(SELECT 1 FROM payroll_period_approvals WHERE payroll_period_id=OLD.payroll_period_id)
 OR EXISTS(SELECT 1 FROM payroll_period_approvals WHERE payroll_period_id=NEW.payroll_period_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_APPROVED_IMMUTABLE'); END;
CREATE TRIGGER IF NOT EXISTS trg_approved_roster_no_delete BEFORE DELETE ON payroll_period_roster
WHEN EXISTS(SELECT 1 FROM payroll_period_approvals WHERE payroll_period_id=OLD.payroll_period_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_APPROVED_IMMUTABLE'); END;

CREATE TRIGGER IF NOT EXISTS trg_approved_period_employee_no_insert BEFORE INSERT ON payroll_period_employees
WHEN EXISTS(SELECT 1 FROM payroll_period_approvals WHERE payroll_period_id=NEW.payroll_period_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_APPROVED_IMMUTABLE'); END;
CREATE TRIGGER IF NOT EXISTS trg_approved_period_employee_no_update BEFORE UPDATE ON payroll_period_employees
WHEN EXISTS(SELECT 1 FROM payroll_period_approvals WHERE payroll_period_id=OLD.payroll_period_id)
 OR EXISTS(SELECT 1 FROM payroll_period_approvals WHERE payroll_period_id=NEW.payroll_period_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_APPROVED_IMMUTABLE'); END;
CREATE TRIGGER IF NOT EXISTS trg_approved_period_employee_no_delete BEFORE DELETE ON payroll_period_employees
WHEN EXISTS(SELECT 1 FROM payroll_period_approvals WHERE payroll_period_id=OLD.payroll_period_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_APPROVED_IMMUTABLE'); END;

CREATE TRIGGER IF NOT EXISTS trg_approved_calculation_no_insert BEFORE INSERT ON payroll_day_calculations
WHEN EXISTS(SELECT 1 FROM payroll_period_approvals WHERE payroll_period_id=NEW.payroll_period_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_APPROVED_IMMUTABLE'); END;
CREATE TRIGGER IF NOT EXISTS trg_approved_calculation_no_update BEFORE UPDATE ON payroll_day_calculations
WHEN EXISTS(SELECT 1 FROM payroll_period_approvals WHERE payroll_period_id=OLD.payroll_period_id)
 OR EXISTS(SELECT 1 FROM payroll_period_approvals WHERE payroll_period_id=NEW.payroll_period_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_APPROVED_IMMUTABLE'); END;
CREATE TRIGGER IF NOT EXISTS trg_approved_calculation_no_delete BEFORE DELETE ON payroll_day_calculations
WHEN EXISTS(SELECT 1 FROM payroll_period_approvals WHERE payroll_period_id=OLD.payroll_period_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_APPROVED_IMMUTABLE'); END;

CREATE TRIGGER IF NOT EXISTS trg_approved_lateness_no_insert BEFORE INSERT ON payroll_lateness_reservations
WHEN EXISTS(SELECT 1 FROM payroll_period_approvals WHERE payroll_period_id=NEW.payroll_period_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_APPROVED_IMMUTABLE'); END;
CREATE TRIGGER IF NOT EXISTS trg_approved_lateness_no_update BEFORE UPDATE ON payroll_lateness_reservations
WHEN EXISTS(SELECT 1 FROM payroll_period_approvals WHERE payroll_period_id=OLD.payroll_period_id)
 OR EXISTS(SELECT 1 FROM payroll_period_approvals WHERE payroll_period_id=NEW.payroll_period_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_APPROVED_IMMUTABLE'); END;
CREATE TRIGGER IF NOT EXISTS trg_approved_lateness_no_delete BEFORE DELETE ON payroll_lateness_reservations
WHEN EXISTS(SELECT 1 FROM payroll_period_approvals WHERE payroll_period_id=OLD.payroll_period_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_APPROVED_IMMUTABLE'); END;

CREATE TRIGGER IF NOT EXISTS trg_approved_deduction_no_insert BEFORE INSERT ON deduction_ledger
WHEN EXISTS(SELECT 1 FROM payroll_period_approvals WHERE payroll_period_id=NEW.payroll_period_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_APPROVED_IMMUTABLE'); END;
CREATE TRIGGER IF NOT EXISTS trg_approved_deduction_no_update BEFORE UPDATE ON deduction_ledger
WHEN EXISTS(SELECT 1 FROM payroll_period_approvals WHERE payroll_period_id=OLD.payroll_period_id)
 OR EXISTS(SELECT 1 FROM payroll_period_approvals WHERE payroll_period_id=NEW.payroll_period_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_APPROVED_IMMUTABLE'); END;
CREATE TRIGGER IF NOT EXISTS trg_approved_deduction_no_delete BEFORE DELETE ON deduction_ledger
WHEN EXISTS(SELECT 1 FROM payroll_period_approvals WHERE payroll_period_id=OLD.payroll_period_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_APPROVED_IMMUTABLE'); END;

CREATE TRIGGER IF NOT EXISTS trg_approved_earning_no_insert BEFORE INSERT ON payroll_earnings
WHEN EXISTS(SELECT 1 FROM payroll_period_approvals WHERE payroll_period_id=NEW.payroll_period_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_APPROVED_IMMUTABLE'); END;

CREATE TRIGGER IF NOT EXISTS trg_approved_final_pay_no_insert BEFORE INSERT ON payroll_final_pay_snapshots
WHEN EXISTS(SELECT 1 FROM payroll_period_approvals WHERE payroll_period_id=NEW.payroll_period_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_APPROVED_IMMUTABLE'); END;

CREATE TRIGGER IF NOT EXISTS trg_approved_extra_shift_no_insert BEFORE INSERT ON extra_shift_requests
WHEN EXISTS(SELECT 1 FROM payroll_period_approvals WHERE payroll_period_id=NEW.payroll_period_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_APPROVED_IMMUTABLE'); END;
CREATE TRIGGER IF NOT EXISTS trg_approved_bonus_no_insert BEFORE INSERT ON bonus_awards
WHEN EXISTS(SELECT 1 FROM payroll_period_approvals WHERE payroll_period_id=NEW.payroll_period_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_APPROVED_IMMUTABLE'); END;

CREATE TRIGGER IF NOT EXISTS trg_approved_period_update_guard
BEFORE UPDATE ON payroll_periods
WHEN EXISTS(SELECT 1 FROM payroll_period_approvals WHERE payroll_period_id=OLD.id)
 AND NOT (
  OLD.status='open' AND NEW.status='closed'
  AND NEW.month_key=OLD.month_key
  AND NEW.created_by_user_id=OLD.created_by_user_id
  AND NEW.request_id=OLD.request_id
 )
BEGIN SELECT RAISE(ABORT,'PAYROLL_APPROVED_IMMUTABLE'); END;

CREATE TRIGGER IF NOT EXISTS trg_approved_extra_shift_no_update BEFORE UPDATE ON extra_shift_requests
WHEN EXISTS(SELECT 1 FROM payroll_period_approvals WHERE payroll_period_id=OLD.payroll_period_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_APPROVED_IMMUTABLE'); END;
CREATE TRIGGER IF NOT EXISTS trg_approved_extra_shift_no_delete BEFORE DELETE ON extra_shift_requests
WHEN EXISTS(SELECT 1 FROM payroll_period_approvals WHERE payroll_period_id=OLD.payroll_period_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_APPROVED_IMMUTABLE'); END;

-- Complete the approval freeze: protect UPDATE and DELETE paths as well as INSERT.
-- A roster manifest is a one-time freeze record. Block REPLACE/reinsert even before approval.
CREATE TRIGGER IF NOT EXISTS trg_payroll_roster_manifest_no_reinsert BEFORE INSERT ON payroll_period_roster_manifests
WHEN EXISTS(SELECT 1 FROM payroll_period_roster_manifests WHERE payroll_period_id=NEW.payroll_period_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_ROSTER_IMMUTABLE'); END;
CREATE TRIGGER IF NOT EXISTS trg_approved_roster_manifest_no_update BEFORE UPDATE ON payroll_period_roster_manifests
WHEN EXISTS(SELECT 1 FROM payroll_period_approvals WHERE payroll_period_id=OLD.payroll_period_id)
 OR EXISTS(SELECT 1 FROM payroll_period_approvals WHERE payroll_period_id=NEW.payroll_period_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_APPROVED_IMMUTABLE'); END;
CREATE TRIGGER IF NOT EXISTS trg_approved_roster_manifest_no_delete BEFORE DELETE ON payroll_period_roster_manifests
WHEN EXISTS(SELECT 1 FROM payroll_period_approvals WHERE payroll_period_id=OLD.payroll_period_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_APPROVED_IMMUTABLE'); END;

CREATE TRIGGER IF NOT EXISTS trg_approved_earning_no_update BEFORE UPDATE ON payroll_earnings
WHEN EXISTS(SELECT 1 FROM payroll_period_approvals WHERE payroll_period_id=OLD.payroll_period_id)
 OR EXISTS(SELECT 1 FROM payroll_period_approvals WHERE payroll_period_id=NEW.payroll_period_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_APPROVED_IMMUTABLE'); END;
CREATE TRIGGER IF NOT EXISTS trg_approved_earning_no_delete BEFORE DELETE ON payroll_earnings
WHEN EXISTS(SELECT 1 FROM payroll_period_approvals WHERE payroll_period_id=OLD.payroll_period_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_APPROVED_IMMUTABLE'); END;

CREATE TRIGGER IF NOT EXISTS trg_approved_final_pay_no_update BEFORE UPDATE ON payroll_final_pay_snapshots
WHEN EXISTS(SELECT 1 FROM payroll_period_approvals WHERE payroll_period_id=OLD.payroll_period_id)
 OR EXISTS(SELECT 1 FROM payroll_period_approvals WHERE payroll_period_id=NEW.payroll_period_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_APPROVED_IMMUTABLE'); END;
CREATE TRIGGER IF NOT EXISTS trg_approved_final_pay_no_delete BEFORE DELETE ON payroll_final_pay_snapshots
WHEN EXISTS(SELECT 1 FROM payroll_period_approvals WHERE payroll_period_id=OLD.payroll_period_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_APPROVED_IMMUTABLE'); END;

CREATE TRIGGER IF NOT EXISTS trg_approved_bonus_no_update BEFORE UPDATE ON bonus_awards
WHEN EXISTS(SELECT 1 FROM payroll_period_approvals WHERE payroll_period_id=OLD.payroll_period_id)
 OR EXISTS(SELECT 1 FROM payroll_period_approvals WHERE payroll_period_id=NEW.payroll_period_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_APPROVED_IMMUTABLE'); END;
CREATE TRIGGER IF NOT EXISTS trg_approved_bonus_no_delete BEFORE DELETE ON bonus_awards
WHEN EXISTS(SELECT 1 FROM payroll_period_approvals WHERE payroll_period_id=OLD.payroll_period_id)
BEGIN SELECT RAISE(ABORT,'PAYROLL_APPROVED_IMMUTABLE'); END;
