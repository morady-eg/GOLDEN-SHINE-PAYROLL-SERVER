-- Prevent Deputy Accounts from approving a payroll that includes their own employee record.
-- Enforce at the database boundary as well as in the Worker handler.
DROP TRIGGER IF EXISTS trg_payroll_period_approval_insert_guard;
CREATE TRIGGER trg_payroll_period_approval_insert_guard
BEFORE INSERT ON payroll_period_approvals
WHEN NOT EXISTS(SELECT 1 FROM payroll_periods p WHERE p.id=NEW.payroll_period_id AND p.status='open')
 OR NOT EXISTS(SELECT 1 FROM users u WHERE u.id=NEW.approved_by_user_id AND u.role='deputy_accounts' AND u.is_active=1)
 OR EXISTS(
   SELECT 1 FROM users u
   JOIN payroll_period_roster r ON r.employee_id=u.employee_id
   WHERE u.id=NEW.approved_by_user_id
     AND u.employee_id IS NOT NULL
     AND r.payroll_period_id=NEW.payroll_period_id
 )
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
BEGIN SELECT RAISE(ABORT,'PAYROLL_SELF_APPROVAL_FORBIDDEN_OR_REQUIREMENTS_NOT_MET'); END;
