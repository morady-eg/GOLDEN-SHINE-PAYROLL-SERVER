-- Freeze the complete eligible employee set for each payroll period.
-- The existing payroll_periods update trigger intentionally permits only close;
-- roster metadata therefore lives in its own immutable manifest table.
CREATE TABLE payroll_period_roster (
 payroll_period_id TEXT NOT NULL REFERENCES payroll_periods(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 employee_id TEXT NOT NULL REFERENCES employees(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 hired_at_snapshot TEXT NOT NULL,
 terminated_at_snapshot TEXT,
 employment_status_snapshot TEXT NOT NULL CHECK(employment_status_snapshot IN ('active','suspended','terminated')),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(payroll_period_id,employee_id),
 CHECK(terminated_at_snapshot IS NULL OR terminated_at_snapshot>=hired_at_snapshot)
);
CREATE INDEX idx_payroll_period_roster_employee ON payroll_period_roster(employee_id,payroll_period_id);

CREATE TABLE payroll_period_roster_manifests (
 payroll_period_id TEXT PRIMARY KEY REFERENCES payroll_periods(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 roster_frozen_at TEXT NOT NULL,
 roster_employee_count INTEGER NOT NULL CHECK(typeof(roster_employee_count)='integer' AND roster_employee_count>0),
 roster_request_id TEXT NOT NULL UNIQUE CHECK(length(trim(roster_request_id))>=8),
 created_by_user_id TEXT NOT NULL REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TRIGGER trg_payroll_roster_insert_guard
BEFORE INSERT ON payroll_period_roster
WHEN NOT EXISTS(
 SELECT 1 FROM payroll_periods p JOIN employees e ON e.id=NEW.employee_id
 WHERE p.id=NEW.payroll_period_id AND p.status='open'
  AND NOT EXISTS(SELECT 1 FROM payroll_period_roster_manifests m WHERE m.payroll_period_id=p.id)
  AND e.hired_at=NEW.hired_at_snapshot
  AND e.terminated_at IS NEW.terminated_at_snapshot
  AND e.employment_status=NEW.employment_status_snapshot
  AND e.hired_at<=date(p.month_key||'-01','+1 month','-1 day')
  AND (e.employment_status<>'terminated' OR e.terminated_at>=p.month_key||'-01')
)
BEGIN SELECT RAISE(ABORT,'PAYROLL_ROSTER_SOURCE_INVALID'); END;

CREATE TRIGGER trg_payroll_roster_manifest_insert_guard
BEFORE INSERT ON payroll_period_roster_manifests
WHEN NOT EXISTS(
 SELECT 1 FROM payroll_periods p JOIN users u ON u.id=NEW.created_by_user_id
 WHERE p.id=NEW.payroll_period_id AND p.status='open'
  AND u.role='ops_manager' AND u.is_active=1
  AND NEW.roster_employee_count=(SELECT COUNT(*) FROM payroll_period_roster r WHERE r.payroll_period_id=p.id)
  AND NEW.roster_employee_count>0
  AND length(trim(NEW.roster_request_id))>=8
  AND length(trim(NEW.roster_frozen_at))>=10
)
BEGIN SELECT RAISE(ABORT,'PAYROLL_ROSTER_FREEZE_INVALID'); END;

CREATE TRIGGER trg_payroll_roster_manifest_audit
AFTER INSERT ON payroll_period_roster_manifests
BEGIN
 INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,after_json,request_id)
 SELECT lower(hex(randomblob(16))),NEW.created_by_user_id,u.role,'payroll_roster.frozen',
  'payroll_period_roster_manifests',NEW.payroll_period_id,
  json_object('roster_employee_count',NEW.roster_employee_count,'roster_frozen_at',NEW.roster_frozen_at),NEW.roster_request_id
 FROM users u WHERE u.id=NEW.created_by_user_id;
END;

CREATE TRIGGER trg_payroll_roster_manifest_no_update
BEFORE UPDATE ON payroll_period_roster_manifests
BEGIN SELECT RAISE(ABORT,'PAYROLL_ROSTER_IMMUTABLE'); END;
CREATE TRIGGER trg_payroll_roster_manifest_no_delete
BEFORE DELETE ON payroll_period_roster_manifests
BEGIN SELECT RAISE(ABORT,'PAYROLL_ROSTER_IMMUTABLE'); END;
CREATE TRIGGER trg_payroll_roster_no_update
BEFORE UPDATE ON payroll_period_roster
BEGIN SELECT RAISE(ABORT,'PAYROLL_ROSTER_IMMUTABLE'); END;
CREATE TRIGGER trg_payroll_roster_no_delete
BEFORE DELETE ON payroll_period_roster
BEGIN SELECT RAISE(ABORT,'PAYROLL_ROSTER_IMMUTABLE'); END;

-- Once frozen, no employee may be added to or removed from the period's eligible set.
CREATE TRIGGER trg_employee_insert_after_roster_freeze
BEFORE INSERT ON employees
WHEN EXISTS(
 SELECT 1 FROM payroll_periods p
 JOIN payroll_period_roster_manifests m ON m.payroll_period_id=p.id
 WHERE p.status='open'
  AND (NEW.hired_at IS NULL OR NEW.hired_at<=date(p.month_key||'-01','+1 month','-1 day'))
  AND (NEW.employment_status<>'terminated' OR NEW.terminated_at IS NULL OR NEW.terminated_at>=p.month_key||'-01')
)
BEGIN SELECT RAISE(ABORT,'PAYROLL_ROSTER_EMPLOYEE_SET_FROZEN'); END;

CREATE TRIGGER trg_employee_eligibility_update_after_roster_freeze
BEFORE UPDATE OF hired_at,terminated_at,employment_status ON employees
WHEN (
 (NEW.hired_at IS NOT OLD.hired_at AND EXISTS(
  SELECT 1 FROM payroll_periods p JOIN payroll_period_roster_manifests m ON m.payroll_period_id=p.id
  WHERE p.status='open' AND (
   (OLD.hired_at IS NULL OR OLD.hired_at<=date(p.month_key||'-01','+1 month','-1 day'))
   AND (OLD.employment_status<>'terminated' OR OLD.terminated_at IS NULL OR OLD.terminated_at>=p.month_key||'-01')
   OR
   (NEW.hired_at IS NULL OR NEW.hired_at<=date(p.month_key||'-01','+1 month','-1 day'))
   AND (NEW.employment_status<>'terminated' OR NEW.terminated_at IS NULL OR NEW.terminated_at>=p.month_key||'-01')
  )
 ))
 OR
 (NEW.terminated_at IS NOT OLD.terminated_at AND EXISTS(
  SELECT 1 FROM payroll_periods p JOIN payroll_period_roster_manifests m ON m.payroll_period_id=p.id
  WHERE p.status='open' AND (
   (OLD.hired_at IS NULL OR OLD.hired_at<=date(p.month_key||'-01','+1 month','-1 day'))
   AND (OLD.employment_status<>'terminated' OR OLD.terminated_at IS NULL OR OLD.terminated_at>=p.month_key||'-01')
   OR
   (NEW.hired_at IS NULL OR NEW.hired_at<=date(p.month_key||'-01','+1 month','-1 day'))
   AND (NEW.employment_status<>'terminated' OR NEW.terminated_at IS NULL OR NEW.terminated_at>=p.month_key||'-01')
  )
 ))
 OR
 ((OLD.employment_status='terminated')<>(NEW.employment_status='terminated')
  AND EXISTS(
   SELECT 1 FROM payroll_periods p JOIN payroll_period_roster_manifests m ON m.payroll_period_id=p.id
   WHERE p.status='open'
    AND (
     ((OLD.hired_at IS NOT NULL AND OLD.hired_at<=date(p.month_key||'-01','+1 month','-1 day'))
      AND (OLD.employment_status<>'terminated' OR OLD.terminated_at>=p.month_key||'-01'))
     <>
     ((NEW.hired_at IS NOT NULL AND NEW.hired_at<=date(p.month_key||'-01','+1 month','-1 day'))
      AND (NEW.employment_status<>'terminated' OR NEW.terminated_at>=p.month_key||'-01'))
    )
  ))
)
BEGIN SELECT RAISE(ABORT,'PAYROLL_ROSTER_EMPLOYEE_SET_FROZEN'); END;

CREATE TRIGGER trg_payroll_snapshot_must_be_in_frozen_roster
BEFORE INSERT ON payroll_period_employees
WHEN EXISTS(
 SELECT 1 FROM payroll_period_roster_manifests m
 JOIN payroll_periods p ON p.id=m.payroll_period_id
 WHERE m.payroll_period_id=NEW.payroll_period_id AND p.status='open'
)
 AND NOT EXISTS(
 SELECT 1 FROM payroll_period_roster r JOIN payroll_periods p ON p.id=r.payroll_period_id
 WHERE r.payroll_period_id=NEW.payroll_period_id AND r.employee_id=NEW.employee_id AND p.status='open'
)
BEGIN SELECT RAISE(ABORT,'PAYROLL_ROSTER_REQUIRED_OR_EMPLOYEE_NOT_IN_ROSTER'); END;

-- Closing requires exact roster-to-snapshot-to-calculation coverage.
-- Pending deductions retain their original close-guard error and precedence.
CREATE TRIGGER trg_payroll_period_close_requires_complete_roster
BEFORE UPDATE OF status ON payroll_periods
WHEN NEW.status='closed'
 AND NOT EXISTS(SELECT 1 FROM deduction_ledger d WHERE d.payroll_period_id=OLD.id AND d.status IN ('pending_supervisor','pending_ops'))
 AND (
  NOT EXISTS(SELECT 1 FROM payroll_period_roster_manifests m WHERE m.payroll_period_id=OLD.id)
  OR (SELECT roster_employee_count FROM payroll_period_roster_manifests WHERE payroll_period_id=OLD.id)
    <>(SELECT COUNT(*) FROM payroll_period_roster r WHERE r.payroll_period_id=OLD.id)
  OR EXISTS(
   SELECT 1 FROM payroll_period_roster r
   LEFT JOIN payroll_period_employees pe
    ON pe.payroll_period_id=r.payroll_period_id AND pe.employee_id=r.employee_id
   LEFT JOIN payroll_day_calculations c ON c.payroll_period_employee_id=pe.id
   WHERE r.payroll_period_id=OLD.id AND (pe.id IS NULL OR c.id IS NULL)
  )
  OR EXISTS(
   SELECT 1 FROM payroll_period_employees pe
   LEFT JOIN payroll_period_roster r ON r.payroll_period_id=pe.payroll_period_id AND r.employee_id=pe.employee_id
   WHERE pe.payroll_period_id=OLD.id AND r.employee_id IS NULL
  )
 )
BEGIN SELECT RAISE(ABORT,'PAYROLL_ROSTER_COVERAGE_INCOMPLETE'); END;
