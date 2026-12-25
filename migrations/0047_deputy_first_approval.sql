-- Enforce deputy-first approval. Ops is the documented fallback only when no active deputy account exists.
DROP TRIGGER IF EXISTS trg_payroll_approval_insert_guard;
CREATE TRIGGER trg_payroll_approval_insert_guard
BEFORE INSERT ON payroll_period_approvals
WHEN NOT EXISTS(SELECT 1 FROM payroll_periods p WHERE p.id=NEW.payroll_period_id AND p.status='open')
 OR NOT EXISTS(SELECT 1 FROM users u WHERE u.id=NEW.approved_by_user_id AND u.role IN ('deputy_accounts','ops_manager') AND u.is_active=1)
 OR EXISTS(SELECT 1 FROM users approver WHERE approver.id=NEW.approved_by_user_id AND approver.role='ops_manager' AND EXISTS(SELECT 1 FROM users deputy WHERE deputy.role='deputy_accounts' AND deputy.is_active=1))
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

DROP TRIGGER IF EXISTS trg_payroll_approval_audit;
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
   'net_total_piasters',NEW.net_total_piasters,'approval_mode',json_extract(NEW.reconciliation_json,'$.approval_mode')),NEW.request_id
 FROM users u WHERE u.id=NEW.approved_by_user_id;
END;
