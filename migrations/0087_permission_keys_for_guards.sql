-- Convert the 18 role-checked guards to permission keys, and keep every one of them reserved.
-- The accepted roles are unchanged: every key below is held by ops_manager only, and the
-- non-grantable list is what keeps it that way. The equivalence test compares this SQL view
-- against effectivePermissions for every role and every key.

CREATE TABLE IF NOT EXISTS permission_ceilings(role TEXT NOT NULL, permission_key TEXT NOT NULL, PRIMARY KEY(role, permission_key));
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('ops_manager','app.releases');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('ops_manager','attendance.edit');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('ops_manager','attendance.punch');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('ops_manager','attendance.read');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('ops_manager','attendance.review');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('ops_manager','attendance.review.override');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('ops_manager','attendance.rules');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('ops_manager','audit.identity.read');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('ops_manager','audit.read');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('ops_manager','bonuses.manage');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('ops_manager','bonuses.read');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('ops_manager','devices.manage');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('ops_manager','employees.delete');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('ops_manager','employees.manage');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('ops_manager','employees.read');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('ops_manager','employees.salary.read');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('ops_manager','expenses.admin');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('ops_manager','expenses.decide');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('ops_manager','expenses.read');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('ops_manager','expenses.review');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('ops_manager','extra_shifts.confirm');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('ops_manager','extra_shifts.manage');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('ops_manager','extra_shifts.read');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('ops_manager','extra_shifts.request');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('ops_manager','final.attendance');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('ops_manager','final.expenses');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('ops_manager','final.extra_shifts');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('ops_manager','final.leave');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('ops_manager','final.site_move');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('ops_manager','final.worktime');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('ops_manager','leave.decide');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('ops_manager','leave.read');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('ops_manager','payroll.adjust');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('ops_manager','payroll.approve');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('ops_manager','payroll.calculate');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('ops_manager','payroll.close');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('ops_manager','payroll.read');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('ops_manager','payroll.write');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('ops_manager','penalties.create');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('ops_manager','penalties.decide');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('ops_manager','penalties.manage');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('ops_manager','penalties.read');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('ops_manager','permissions.manage');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('ops_manager','permissions.read');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('ops_manager','requests.add');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('ops_manager','self.attendance.read');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('ops_manager','self.payroll.read');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('ops_manager','self.view');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('ops_manager','shifts.manage');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('ops_manager','sites.manage');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('ops_manager','sites.read');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('ops_manager','users.manage');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('ops_manager','users.read');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('ops_manager','weekly_rest.manage');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('employee','attendance.punch');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('employee','bonuses.read');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('employee','extra_shifts.read');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('employee','extra_shifts.request');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('employee','leave.read');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('employee','requests.add');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('employee','self.attendance.read');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('employee','self.payroll.read');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('employee','self.view');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('general_supervisor','attendance.edit');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('general_supervisor','attendance.read');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('general_supervisor','attendance.review');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('general_supervisor','bonuses.read');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('general_supervisor','employees.read');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('general_supervisor','expenses.review');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('general_supervisor','extra_shifts.confirm');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('general_supervisor','extra_shifts.read');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('general_supervisor','leave.read');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('general_supervisor','penalties.create');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('general_supervisor','requests.add');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('general_supervisor','sites.read');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('gm','attendance.read');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('gm','audit.read');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('gm','bonuses.read');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('gm','employees.read');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('gm','employees.salary.read');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('gm','expenses.read');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('gm','extra_shifts.read');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('gm','leave.read');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('gm','payroll.read');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('gm','penalties.read');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('gm','self.view');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('gm','sites.read');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('gm','users.read');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('deputy_accounts','attendance.read');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('deputy_accounts','audit.read');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('deputy_accounts','bonuses.read');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('deputy_accounts','employees.read');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('deputy_accounts','employees.salary.read');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('deputy_accounts','expenses.decide');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('deputy_accounts','expenses.read');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('deputy_accounts','extra_shifts.read');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('deputy_accounts','leave.read');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('deputy_accounts','payroll.approve');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('deputy_accounts','payroll.calculate');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('deputy_accounts','payroll.read');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('deputy_accounts','penalties.read');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('deputy_accounts','self.view');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('deputy_accounts','sites.read');
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('deputy_accounts','users.read');
CREATE TABLE IF NOT EXISTS reserved_permissions(permission_key TEXT PRIMARY KEY);
INSERT OR IGNORE INTO reserved_permissions(permission_key) VALUES('app.releases');
INSERT OR IGNORE INTO reserved_permissions(permission_key) VALUES('attendance.review.override');
INSERT OR IGNORE INTO reserved_permissions(permission_key) VALUES('attendance.rules');
INSERT OR IGNORE INTO reserved_permissions(permission_key) VALUES('audit.identity.read');
INSERT OR IGNORE INTO reserved_permissions(permission_key) VALUES('bonuses.manage');
INSERT OR IGNORE INTO reserved_permissions(permission_key) VALUES('devices.manage');
INSERT OR IGNORE INTO reserved_permissions(permission_key) VALUES('employees.delete');
INSERT OR IGNORE INTO reserved_permissions(permission_key) VALUES('employees.manage');
INSERT OR IGNORE INTO reserved_permissions(permission_key) VALUES('employees.salary.read');
INSERT OR IGNORE INTO reserved_permissions(permission_key) VALUES('expenses.admin');
INSERT OR IGNORE INTO reserved_permissions(permission_key) VALUES('extra_shifts.manage');
INSERT OR IGNORE INTO reserved_permissions(permission_key) VALUES('payroll.adjust');
INSERT OR IGNORE INTO reserved_permissions(permission_key) VALUES('payroll.approve');
INSERT OR IGNORE INTO reserved_permissions(permission_key) VALUES('payroll.close');
INSERT OR IGNORE INTO reserved_permissions(permission_key) VALUES('payroll.write');
INSERT OR IGNORE INTO reserved_permissions(permission_key) VALUES('penalties.manage');
INSERT OR IGNORE INTO reserved_permissions(permission_key) VALUES('permissions.manage');
INSERT OR IGNORE INTO reserved_permissions(permission_key) VALUES('shifts.manage');
INSERT OR IGNORE INTO reserved_permissions(permission_key) VALUES('users.manage');
INSERT OR IGNORE INTO reserved_permissions(permission_key) VALUES('weekly_rest.manage');

-- Effective permissions, in SQL, the way effectivePermissions computes them in code: the role's
-- ceiling, minus a revoke, plus a grant only when the key is not reserved.
DROP VIEW IF EXISTS v_effective_permissions;
CREATE VIEW v_effective_permissions AS
 SELECT u.id AS user_id, c.permission_key AS permission_key
 FROM users u JOIN permission_ceilings c ON c.role=u.role
 WHERE NOT EXISTS(SELECT 1 FROM user_permission_overrides o WHERE o.user_id=u.id AND o.permission_key=c.permission_key AND o.effect='revoke')
 UNION
 SELECT u.id AS user_id, o.permission_key AS permission_key
 FROM users u JOIN user_permission_overrides o ON o.user_id=u.id AND o.effect='grant'
 WHERE o.permission_key NOT IN (SELECT permission_key FROM reserved_permissions);

DROP TRIGGER IF EXISTS trg_bonus_award_insert_guard;
CREATE TRIGGER trg_bonus_award_insert_guard
BEFORE INSERT ON bonus_awards
WHEN NOT EXISTS(
 SELECT 1 FROM payroll_periods p
 JOIN payroll_period_employees pe ON pe.id=NEW.payroll_period_employee_id
 JOIN users u ON u.id=NEW.created_by_user_id AND EXISTS(SELECT 1 FROM v_effective_permissions p WHERE p.user_id=u.id AND p.permission_key='bonuses.manage') AND u.is_active=1
  AND (u.employee_id IS NULL OR u.employee_id<>NEW.employee_id)
 WHERE p.id=NEW.payroll_period_id AND p.status='open'
  AND pe.payroll_period_id=p.id AND pe.employee_id=NEW.employee_id
)
BEGIN SELECT RAISE(ABORT,'BONUS_AWARD_OPS_OR_PERIOD_INVALID'); END;

DROP TRIGGER IF EXISTS trg_extra_shift_catalog_insert_guard;
CREATE TRIGGER trg_extra_shift_catalog_insert_guard
BEFORE INSERT ON extra_shift_catalog
WHEN NOT EXISTS(SELECT 1 FROM users WHERE id=NEW.created_by_user_id AND EXISTS(SELECT 1 FROM v_effective_permissions p WHERE p.user_id=id AND p.permission_key='extra_shifts.manage') AND is_active=1)
BEGIN SELECT RAISE(ABORT,'EXTRA_SHIFT_CATALOG_OPS_ONLY'); END;

DROP TRIGGER IF EXISTS trg_extra_shift_price_insert_guard;
CREATE TRIGGER trg_extra_shift_price_insert_guard
BEFORE INSERT ON extra_shift_prices
WHEN NOT EXISTS(
 SELECT 1 FROM users u JOIN extra_shift_catalog c ON c.id=NEW.catalog_id
 WHERE u.id=NEW.created_by_user_id AND EXISTS(SELECT 1 FROM v_effective_permissions p WHERE p.user_id=u.id AND p.permission_key='extra_shifts.manage') AND u.is_active=1 AND c.is_active=1
)
OR NEW.effective_from<date('now')
OR EXISTS(SELECT 1 FROM extra_shift_prices p WHERE p.catalog_id=NEW.catalog_id AND p.effective_from>=NEW.effective_from)
BEGIN SELECT RAISE(ABORT,'EXTRA_SHIFT_PRICE_OPS_OR_CHRONOLOGY_INVALID'); END;

DROP TRIGGER IF EXISTS trg_device_decision_guard;
CREATE TRIGGER trg_device_decision_guard
BEFORE UPDATE ON devices
WHEN NEW.id IS NOT OLD.id
 OR NEW.user_id IS NOT OLD.user_id
 OR NEW.device_fingerprint_hash IS NOT OLD.device_fingerprint_hash
 OR NEW.created_at IS NOT OLD.created_at
 OR NOT (
  (OLD.status='pending' AND NEW.status='approved'
   AND NEW.approved_by IS NOT NULL AND NEW.approved_at IS NOT NULL
   AND NEW.approved_at IS NOT OLD.approved_at
   AND NEW.blocked_by IS NULL AND NEW.blocked_at IS NULL)
  OR
  (OLD.status IN ('pending','approved') AND NEW.status='blocked'
   AND NEW.blocked_by IS NOT NULL AND NEW.blocked_at IS NOT NULL
   AND NEW.blocked_at IS NOT OLD.blocked_at
   AND NEW.approved_by IS OLD.approved_by AND NEW.approved_at IS OLD.approved_at)
  OR
  (OLD.status='blocked' AND NEW.status='approved'
   AND NEW.approved_by IS NOT NULL AND NEW.approved_at IS NOT NULL
   AND NEW.approved_at IS NOT OLD.approved_at
   AND NEW.blocked_by IS NULL AND NEW.blocked_at IS NULL)
 )
 OR NOT EXISTS(
  SELECT 1 FROM users actor
  WHERE actor.id=CASE WHEN NEW.status='blocked' THEN NEW.blocked_by ELSE NEW.approved_by END
   AND EXISTS(SELECT 1 FROM v_effective_permissions p WHERE p.user_id=actor.id AND p.permission_key='devices.manage') AND actor.is_active=1
 )
BEGIN SELECT RAISE(ABORT,'DEVICE_TRANSITION_ACTOR_OR_STATE_INVALID'); END;

DROP TRIGGER IF EXISTS trg_shift_assignment_active_insert;
CREATE TRIGGER trg_shift_assignment_active_insert
BEFORE INSERT ON employee_shift_assignments
WHEN NOT EXISTS(
 SELECT 1 FROM users u
 WHERE u.id=NEW.created_by AND EXISTS(SELECT 1 FROM v_effective_permissions p WHERE p.user_id=u.id AND p.permission_key='shifts.manage') AND u.is_active=1
)
OR NOT EXISTS(
 SELECT 1 FROM employees e
 JOIN sites s ON s.id=e.site_id
 WHERE e.id=NEW.employee_id AND e.employment_status='active'
  AND NEW.site_id_snapshot=e.site_id
  AND NEW.timezone_snapshot=s.timezone
  AND length(trim(NEW.timezone_snapshot)) BETWEEN 1 AND 80
)
OR NEW.snapshot_provenance<>'captured_at_assignment'
OR NOT EXISTS(
 SELECT 1 FROM shifts sh
 WHERE sh.id=NEW.shift_id AND sh.is_active=1
  AND NEW.shift_code_snapshot=sh.code
  AND NEW.shift_name_snapshot=sh.name
  AND NEW.start_time_snapshot=sh.start_time
  AND NEW.end_time_snapshot=sh.end_time
  AND NEW.grace_minutes_snapshot=sh.grace_minutes
)
OR length(NEW.effective_from)<>10
OR date(NEW.effective_from) IS NULL
OR strftime('%Y-%m-%d',julianday(NEW.effective_from))<>NEW.effective_from
OR (NEW.effective_to IS NOT NULL AND (
 length(NEW.effective_to)<>10 OR date(NEW.effective_to) IS NULL
 OR strftime('%Y-%m-%d',julianday(NEW.effective_to))<>NEW.effective_to
 OR NEW.effective_to<NEW.effective_from
))
BEGIN SELECT RAISE(ABORT,'SHIFT_ASSIGNMENT_SOURCE_OR_ACTOR_INVALID'); END;

DROP TRIGGER IF EXISTS trg_shift_assignment_closure_insert_guard;
CREATE TRIGGER trg_shift_assignment_closure_insert_guard
BEFORE INSERT ON employee_shift_assignment_closures
WHEN NOT EXISTS(
 SELECT 1 FROM users u
 WHERE u.id=NEW.created_by_user_id AND EXISTS(SELECT 1 FROM v_effective_permissions p WHERE p.user_id=u.id AND p.permission_key='shifts.manage') AND u.is_active=1
)
OR NOT EXISTS(
 SELECT 1 FROM employee_shift_assignments a
 WHERE a.id=NEW.assignment_id AND a.employee_id=NEW.employee_id
  AND a.effective_to IS NULL AND NEW.effective_to>=a.effective_from
)
OR EXISTS(
 SELECT 1 FROM attendance_days a
 WHERE a.employee_id=NEW.employee_id AND a.work_date>NEW.effective_to
)
OR EXISTS(
 SELECT 1
 FROM employee_shift_assignments a
 JOIN payroll_calculation_locks l ON l.employee_id=a.employee_id
 JOIN payroll_periods p ON p.id=l.payroll_period_id
 WHERE a.id=NEW.assignment_id
  AND date(p.month_key||'-01','+1 month','-1 day')>NEW.effective_to
  AND date(p.month_key||'-01','+1 month','-1 day')>=a.effective_from
  AND (l.status='completed' OR (l.status='processing' AND l.lease_until_ms>CAST(strftime('%s','now') AS INTEGER)*1000))
)
BEGIN SELECT RAISE(ABORT,'SHIFT_ASSIGNMENT_CLOSURE_INVALID_OR_FROZEN'); END;

DROP TRIGGER IF EXISTS trg_employee_weekly_rest_schedule_insert_guard;
CREATE TRIGGER trg_employee_weekly_rest_schedule_insert_guard
BEFORE INSERT ON employee_weekly_rest_schedules
WHEN NOT EXISTS(
  SELECT 1 FROM users u
  WHERE u.id=NEW.created_by_user_id AND EXISTS(SELECT 1 FROM v_effective_permissions p WHERE p.user_id=u.id AND p.permission_key='weekly_rest.manage') AND u.is_active=1
)
OR NOT EXISTS(
  SELECT 1 FROM employees e
  WHERE e.id=NEW.employee_id
    AND e.employment_status='active'
    AND e.hired_at IS NOT NULL
    AND NEW.effective_from>=substr(e.hired_at,1,10)
)
OR EXISTS(
  SELECT 1 FROM employee_weekly_rest_schedules s
  WHERE s.employee_id=NEW.employee_id
    AND NEW.effective_from<=s.effective_from
)
OR (
  EXISTS(SELECT 1 FROM employee_weekly_rest_schedules s WHERE s.employee_id=NEW.employee_id)
  AND NEW.effective_from<date('now')
)
OR EXISTS(
  SELECT 1
  FROM payroll_period_employees pe
  JOIN payroll_periods p ON p.id=pe.payroll_period_id
  WHERE pe.employee_id=NEW.employee_id
    AND NEW.effective_from<=date(p.month_key||'-01','+1 month','-1 day')
)
OR EXISTS(
  SELECT 1 FROM attendance_days a
  WHERE a.employee_id=NEW.employee_id
    AND a.work_date>=NEW.effective_from
    AND CAST(strftime('%w',a.work_date) AS INTEGER)=NEW.day_of_week
)
OR EXISTS(
  SELECT 1 FROM weekly_rest_requests w
  WHERE w.employee_id=NEW.employee_id
    AND w.rest_date>=NEW.effective_from
    AND w.status IN ('pending_ops','approved')
    AND CAST(strftime('%w',w.rest_date) AS INTEGER)<>NEW.day_of_week
)
BEGIN SELECT RAISE(ABORT,'WEEKLY_REST_SCHEDULE_ACTOR_DATE_OR_HISTORY_INVALID'); END;

DROP TRIGGER IF EXISTS trg_employee_weekly_rest_schedule_update_guard;
CREATE TRIGGER trg_employee_weekly_rest_schedule_update_guard
BEFORE UPDATE ON employee_weekly_rest_schedules
WHEN NOT (
 (
  OLD.deletion_requested_by_user_id IS NULL
  AND NEW.deletion_requested_by_user_id IS NOT NULL
  AND NEW.deletion_request_id IS NOT NULL
  AND length(trim(NEW.deletion_request_id))>=8
  AND EXISTS(SELECT 1 FROM users u WHERE u.id=NEW.deletion_requested_by_user_id AND EXISTS(SELECT 1 FROM v_effective_permissions p WHERE p.user_id=u.id AND p.permission_key='weekly_rest.manage') AND u.is_active=1)
  AND NOT EXISTS(
   SELECT 1 FROM payroll_period_employees pe
   JOIN payroll_periods p ON p.id=pe.payroll_period_id
   WHERE pe.employee_id=OLD.employee_id AND OLD.effective_from<=date(p.month_key||'-01','+1 month','-1 day')
  )
  AND NOT EXISTS(
   SELECT 1 FROM weekly_rest_requests w
   WHERE w.employee_id=OLD.employee_id AND w.rest_date>=OLD.effective_from
    AND w.status IN ('pending_ops','approved')
    AND CAST(strftime('%w',w.rest_date) AS INTEGER)=OLD.day_of_week
  )
  AND (OLD.effective_from>date('now') OR OLD.effective_from=(SELECT MIN(s.effective_from) FROM employee_weekly_rest_schedules s WHERE s.employee_id=OLD.employee_id))
 )
 OR (
  NEW.deletion_requested_by_user_id IS OLD.deletion_requested_by_user_id
  AND NEW.deletion_request_id IS OLD.deletion_request_id
  AND NEW.cancelled_at IS NOT OLD.cancelled_at
 )
)
BEGIN SELECT RAISE(ABORT,'WEEKLY_REST_SCHEDULE_IMMUTABLE'); END;

DROP TRIGGER IF EXISTS trg_employee_weekly_rest_schedule_delete_guard;
CREATE TRIGGER trg_employee_weekly_rest_schedule_delete_guard
BEFORE DELETE ON employee_weekly_rest_schedules
WHEN OLD.deletion_requested_by_user_id IS NULL
 OR OLD.deletion_request_id IS NULL
 OR NOT EXISTS(
   SELECT 1 FROM users u
   WHERE u.id=OLD.deletion_requested_by_user_id AND EXISTS(SELECT 1 FROM v_effective_permissions p WHERE p.user_id=u.id AND p.permission_key='weekly_rest.manage') AND u.is_active=1
 )
 OR EXISTS(
   SELECT 1
   FROM payroll_period_employees pe
   JOIN payroll_periods p ON p.id=pe.payroll_period_id
   WHERE pe.employee_id=OLD.employee_id
     AND OLD.effective_from<=date(p.month_key||'-01','+1 month','-1 day')
 )
 OR EXISTS(
   SELECT 1 FROM weekly_rest_requests w
   WHERE w.employee_id=OLD.employee_id
     AND w.rest_date>=OLD.effective_from
     AND w.status IN ('pending_ops','approved')
     AND CAST(strftime('%w',w.rest_date) AS INTEGER)=OLD.day_of_week
 )
 OR NOT (
   OLD.effective_from>date('now')
   OR OLD.effective_from=(
     SELECT MIN(s.effective_from) FROM employee_weekly_rest_schedules s
     WHERE s.employee_id=OLD.employee_id
   )
 )
BEGIN SELECT RAISE(ABORT,'WEEKLY_REST_SCHEDULE_IMMUTABLE'); END;

DROP TRIGGER IF EXISTS trg_penalty_rule_create_ops;
CREATE TRIGGER trg_penalty_rule_create_ops
BEFORE INSERT ON penalty_rules
WHEN NOT EXISTS(
 SELECT 1 FROM users u
 WHERE u.id=NEW.created_by_user_id AND EXISTS(SELECT 1 FROM v_effective_permissions p WHERE p.user_id=u.id AND p.permission_key='penalties.manage') AND u.is_active=1
)
 OR NEW.version<>COALESCE((SELECT MAX(r.version)+1 FROM penalty_rules r WHERE r.rule_code=NEW.rule_code),1)
 OR EXISTS(
 SELECT 1 FROM penalty_rules r
 WHERE r.rule_code=NEW.rule_code
  AND (
   r.effective_from>=NEW.effective_from
   OR (r.effective_to IS NOT NULL AND NEW.effective_from<r.effective_to)
  )
 )
BEGIN SELECT RAISE(ABORT,'PENALTY_RULE_OPS_OR_VERSION_INVALID'); END;

DROP TRIGGER IF EXISTS trg_final_pay_insert_guard;
CREATE TRIGGER trg_final_pay_insert_guard
BEFORE INSERT ON payroll_final_pay_snapshots
WHEN
 NOT EXISTS(SELECT 1 FROM payroll_periods p WHERE p.id=NEW.payroll_period_id AND p.status='open')
 OR NOT EXISTS(SELECT 1 FROM users u WHERE u.id=NEW.created_by_user_id AND EXISTS(SELECT 1 FROM v_effective_permissions p WHERE p.user_id=u.id AND p.permission_key='payroll.write') AND u.is_active=1)
 OR NOT EXISTS(
  SELECT 1 FROM payroll_day_calculations c
  WHERE c.payroll_period_employee_id=NEW.payroll_period_employee_id
   AND c.payroll_period_id=NEW.payroll_period_id
   AND c.employee_id=NEW.employee_id
   AND c.base_pay_piasters=NEW.base_pay_piasters
   AND json_extract(NEW.calculation_json,'$.source_snapshot.calculation_id')=c.id
   AND json_extract(NEW.calculation_json,'$.source_snapshot.calculation_source_hash')=c.source_hash
 )
 OR NOT EXISTS(
  SELECT 1 FROM payroll_lateness_reservations r
  JOIN payroll_day_calculations c ON c.id=r.payroll_day_calculation_id
  WHERE r.payroll_period_employee_id=NEW.payroll_period_employee_id
   AND r.payroll_period_id=NEW.payroll_period_id
   AND r.employee_id=NEW.employee_id
   AND r.status='ready'
   AND r.source_hash=c.source_hash
   AND json_extract(NEW.calculation_json,'$.source_snapshot.lateness_reservation_id')=r.id
   AND json_extract(NEW.calculation_json,'$.source_snapshot.lateness_source_hash')=r.source_hash
 )
 OR EXISTS(SELECT 1 FROM deduction_ledger d WHERE d.payroll_period_employee_id=NEW.payroll_period_employee_id AND d.status IN ('pending_supervisor','pending_ops','approved'))
 OR EXISTS(SELECT 1 FROM deduction_ledger d WHERE d.payroll_period_employee_id=NEW.payroll_period_employee_id AND d.status='applied' AND d.category='lateness')
 OR NEW.earnings_total_piasters<>COALESCE((
   SELECT SUM(e.amount_piasters) FROM payroll_earnings e
   WHERE e.payroll_period_employee_id=NEW.payroll_period_employee_id
 ),0)
 OR NEW.deductions_requested_piasters<>(
   COALESCE((SELECT SUM(d.amount_piasters) FROM deduction_ledger d
    WHERE d.payroll_period_employee_id=NEW.payroll_period_employee_id AND d.status='applied'),0)
   + COALESCE((SELECT r.amount_piasters FROM payroll_lateness_reservations r
    WHERE r.payroll_period_employee_id=NEW.payroll_period_employee_id AND r.status='ready'),0)
 )
 OR COALESCE(CAST(json_extract(NEW.calculation_json,'$.base_pay_piasters') AS INTEGER),-1)<>NEW.base_pay_piasters
 OR COALESCE(CAST(json_extract(NEW.calculation_json,'$.earnings_total_piasters') AS INTEGER),-1)<>NEW.earnings_total_piasters
 OR COALESCE(CAST(json_extract(NEW.calculation_json,'$.gross_entitlement_piasters') AS INTEGER),-1)<>NEW.gross_entitlement_piasters
 OR COALESCE(CAST(json_extract(NEW.calculation_json,'$.deductions_requested_piasters') AS INTEGER),-1)<>NEW.deductions_requested_piasters
 OR COALESCE(CAST(json_extract(NEW.calculation_json,'$.deductions_withheld_piasters') AS INTEGER),-1)<>NEW.deductions_withheld_piasters
 OR COALESCE(CAST(json_extract(NEW.calculation_json,'$.deductions_uncollected_piasters') AS INTEGER),-1)<>NEW.deductions_uncollected_piasters
 OR COALESCE(CAST(json_extract(NEW.calculation_json,'$.net_pay_piasters') AS INTEGER),-1)<>NEW.net_pay_piasters
 OR json_extract(NEW.calculation_json,'$.allocation_policy') IS NOT 'penalty_then_lateness_then_expense'
 OR json_extract(NEW.calculation_json,'$.uncollected_policy') IS NOT 'informational_only_no_debt_no_carry_forward'
 OR json_type(NEW.calculation_json,'$.source_snapshot.earnings') IS NOT 'array'
 OR json_type(NEW.calculation_json,'$.source_snapshot.deductions') IS NOT 'array'
 OR (SELECT COUNT(*) FROM json_each(NEW.calculation_json,'$.source_snapshot.earnings'))
    <>(SELECT COUNT(*) FROM payroll_earnings e WHERE e.payroll_period_employee_id=NEW.payroll_period_employee_id)
 OR EXISTS(
  SELECT 1 FROM payroll_earnings e
  WHERE e.payroll_period_employee_id=NEW.payroll_period_employee_id
   AND NOT EXISTS(SELECT 1 FROM json_each(NEW.calculation_json,'$.source_snapshot.earnings') j
    WHERE json_extract(j.value,'$.id')=e.id
     AND json_extract(j.value,'$.earning_type')=e.earning_type
     AND json_extract(j.value,'$.source_id')=e.source_id
     AND CAST(json_extract(j.value,'$.amount_piasters') AS INTEGER)=e.amount_piasters)
 )
 OR (SELECT COUNT(*) FROM json_each(NEW.calculation_json,'$.source_snapshot.deductions'))
    <>(SELECT COUNT(*) FROM deduction_ledger d WHERE d.payroll_period_employee_id=NEW.payroll_period_employee_id AND d.status='applied')
      + 1
 OR EXISTS(
  SELECT 1 FROM deduction_ledger d
  WHERE d.payroll_period_employee_id=NEW.payroll_period_employee_id AND d.status='applied'
   AND NOT EXISTS(SELECT 1 FROM json_each(NEW.calculation_json,'$.source_snapshot.deductions') j
    WHERE json_extract(j.value,'$.id')=d.id
     AND json_extract(j.value,'$.category')=d.category
     AND json_extract(j.value,'$.source_type')=d.source_type
     AND json_extract(j.value,'$.source_id')=d.source_id
     AND CAST(json_extract(j.value,'$.requested_piasters') AS INTEGER)=d.amount_piasters)
 )
 OR NOT EXISTS(
  SELECT 1 FROM payroll_lateness_reservations r
  WHERE r.payroll_period_employee_id=NEW.payroll_period_employee_id
   AND EXISTS(SELECT 1 FROM json_each(NEW.calculation_json,'$.source_snapshot.deductions') j
    WHERE json_extract(j.value,'$.id')=r.id
     AND json_extract(j.value,'$.category')='lateness'
     AND json_extract(j.value,'$.source_type')='attendance'
     AND json_extract(j.value,'$.source_id')=r.id
     AND CAST(json_extract(j.value,'$.requested_piasters') AS INTEGER)=r.amount_piasters)
 )
 OR COALESCE((SELECT SUM(CAST(json_extract(j.value,'$.requested_piasters') AS INTEGER))
   FROM json_each(NEW.calculation_json,'$.source_snapshot.deductions') j),-1)<>NEW.deductions_requested_piasters
 OR COALESCE((SELECT SUM(CAST(json_extract(j.value,'$.deducted_piasters') AS INTEGER))
   FROM json_each(NEW.calculation_json,'$.source_snapshot.deductions') j),-1)<>NEW.deductions_withheld_piasters
 OR COALESCE((SELECT SUM(CAST(json_extract(j.value,'$.uncollected_piasters') AS INTEGER))
   FROM json_each(NEW.calculation_json,'$.source_snapshot.deductions') j),-1)<>NEW.deductions_uncollected_piasters
 OR EXISTS(
  WITH allocations AS (
   SELECT json_extract(j.value,'$.id') AS id,
    json_extract(j.value,'$.category') AS category,
    CAST(json_extract(j.value,'$.requested_piasters') AS INTEGER) AS requested,
    CAST(json_extract(j.value,'$.deducted_piasters') AS INTEGER) AS deducted,
    CAST(json_extract(j.value,'$.uncollected_piasters') AS INTEGER) AS uncollected,
    COALESCE(d.created_at,'') AS created_at
   FROM json_each(NEW.calculation_json,'$.source_snapshot.deductions') j
   LEFT JOIN deduction_ledger d ON d.id=json_extract(j.value,'$.id')
  ), ranked AS (
   SELECT *,COALESCE(SUM(requested) OVER (
    ORDER BY CASE category WHEN 'penalty' THEN 1 WHEN 'lateness' THEN 2 WHEN 'expense' THEN 3 ELSE 4 END,
     created_at,id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
   ),0) AS prior_requested
   FROM allocations
  )
  SELECT 1 FROM ranked
  WHERE requested<0 OR deducted<>MIN(requested,MAX(NEW.base_pay_piasters-prior_requested,0))
   OR uncollected<>requested-deducted
 )
 OR lower(NEW.source_hash)<>NEW.source_hash
 OR length(NEW.source_hash)<>64 OR NEW.source_hash GLOB '*[^0-9a-f]*'
BEGIN SELECT RAISE(ABORT,'FINAL_PAY_SOURCE_OR_TOTAL_MISMATCH'); END;

DROP TRIGGER IF EXISTS trg_payroll_calculation_lock_insert;
CREATE TRIGGER trg_payroll_calculation_lock_insert
BEFORE INSERT ON payroll_calculation_locks
WHEN NEW.status<>'processing'
 OR NEW.lease_until_ms<=CAST(strftime('%s','now') AS INTEGER)*1000
 OR NOT EXISTS(SELECT 1 FROM users u WHERE u.id=NEW.actor_user_id AND EXISTS(SELECT 1 FROM v_effective_permissions p WHERE p.user_id=u.id AND p.permission_key='payroll.write') AND u.is_active=1)
 OR NOT EXISTS(
  SELECT 1 FROM payroll_periods p
  JOIN payroll_period_employees pe ON pe.payroll_period_id=p.id
  WHERE p.id=NEW.payroll_period_id AND p.status='open'
   AND pe.id=NEW.payroll_period_employee_id AND pe.employee_id=NEW.employee_id
 )
BEGIN SELECT RAISE(ABORT,'PAYROLL_CALCULATION_LOCK_INVALID'); END;

DROP TRIGGER IF EXISTS trg_payroll_calculation_lock_update;
CREATE TRIGGER trg_payroll_calculation_lock_update
BEFORE UPDATE ON payroll_calculation_locks
WHEN OLD.status='completed'
 OR NEW.payroll_period_employee_id<>OLD.payroll_period_employee_id
 OR NEW.payroll_period_id<>OLD.payroll_period_id
 OR NEW.employee_id<>OLD.employee_id
 OR NEW.created_at<>OLD.created_at
 OR NOT EXISTS(SELECT 1 FROM users u WHERE u.id=NEW.actor_user_id AND EXISTS(SELECT 1 FROM v_effective_permissions p WHERE p.user_id=u.id AND p.permission_key='payroll.write') AND u.is_active=1)
 OR NOT (
  (OLD.status='processing' AND NEW.status='processing' AND NEW.request_id=OLD.request_id
   AND NEW.actor_user_id=OLD.actor_user_id AND NEW.lease_until_ms>OLD.lease_until_ms)
  OR (OLD.status='processing' AND NEW.status IN ('completed','released')
   AND NEW.request_id=OLD.request_id AND NEW.actor_user_id=OLD.actor_user_id)
  OR (OLD.status='released' AND NEW.status='processing'
   AND NEW.lease_until_ms>CAST(strftime('%s','now') AS INTEGER)*1000)
  OR (OLD.status='processing' AND NEW.status='processing'
   AND OLD.lease_until_ms<=CAST(strftime('%s','now') AS INTEGER)*1000
   AND NEW.request_id<>OLD.request_id
   AND NEW.lease_until_ms>CAST(strftime('%s','now') AS INTEGER)*1000)
 )
BEGIN SELECT RAISE(ABORT,'PAYROLL_CALCULATION_LOCK_TRANSITION_INVALID'); END;

DROP TRIGGER IF EXISTS trg_payroll_day_calculation_insert_guard;
CREATE TRIGGER trg_payroll_day_calculation_insert_guard
BEFORE INSERT ON payroll_day_calculations
WHEN NOT EXISTS(
 SELECT 1 FROM payroll_periods p
 JOIN payroll_period_employees pe ON pe.payroll_period_id=p.id
 JOIN users u ON u.id=NEW.created_by_user_id
 JOIN payroll_calculation_locks l ON l.payroll_period_employee_id=pe.id
 WHERE p.id=NEW.payroll_period_id AND p.status='open'
  AND pe.id=NEW.payroll_period_employee_id AND pe.employee_id=NEW.employee_id
  AND u.id=l.actor_user_id AND EXISTS(SELECT 1 FROM v_effective_permissions p WHERE p.user_id=u.id AND p.permission_key='payroll.write') AND u.is_active=1
  AND l.status='processing' AND l.request_id=NEW.request_id
  AND l.lease_until_ms>CAST(strftime('%s','now') AS INTEGER)*1000
  AND NEW.request_id=l.request_id
  AND NEW.base_pay_piasters=CAST((pe.base_salary_piasters*NEW.payable_days+15)/30 AS INTEGER)
  AND json_extract(NEW.source_snapshot_json,'$.employee_id')=NEW.employee_id
  AND json_extract(NEW.source_snapshot_json,'$.month_key')=p.month_key
  AND json_extract(NEW.source_snapshot_json,'$.salary_history_id')=pe.salary_source_version
  AND json_extract(NEW.source_snapshot_json,'$.monthly_salary_piasters')=pe.base_salary_piasters
  AND json_extract(NEW.source_snapshot_json,'$.payable_days')=NEW.payable_days
  AND json_extract(NEW.source_snapshot_json,'$.absence_days')=NEW.absence_days
  AND json_extract(NEW.source_snapshot_json,'$.base_pay_piasters')=NEW.base_pay_piasters
  AND json_array_length(json_extract(NEW.source_snapshot_json,'$.derivation.absence_dates'))=NEW.absence_days
  AND json_type(NEW.source_snapshot_json,'$.derivation.excluded_calendar_dates')='array'
  AND NEW.source_hash=lower(NEW.source_hash) AND length(NEW.source_hash)=64
  AND NEW.source_hash NOT GLOB '*[^0-9a-f]*'
)
BEGIN SELECT RAISE(ABORT,'PAYROLL_DAY_CALCULATION_SOURCE_OR_LOCK_INVALID'); END;

DROP TRIGGER IF EXISTS trg_payroll_earnings_insert_guard;
CREATE TRIGGER trg_payroll_earnings_insert_guard
BEFORE INSERT ON payroll_earnings
WHEN NOT EXISTS(
 SELECT 1 FROM payroll_periods p
 JOIN payroll_period_employees pe ON pe.id=NEW.payroll_period_employee_id
 JOIN users actor ON actor.id=NEW.created_by_user_id AND EXISTS(SELECT 1 FROM v_effective_permissions p WHERE p.user_id=actor.id AND p.permission_key='payroll.write') AND actor.is_active=1
 WHERE p.id=NEW.payroll_period_id AND p.status='open'
  AND pe.payroll_period_id=p.id AND pe.employee_id=NEW.employee_id
  AND (
   (NEW.earning_type='extra_shift' AND EXISTS(SELECT 1 FROM extra_shift_requests x
    WHERE x.id=NEW.source_id AND x.status='approved' AND x.payroll_period_id=p.id
     AND x.payroll_period_employee_id=pe.id AND x.employee_id=NEW.employee_id
     AND x.amount_piasters=NEW.amount_piasters AND x.decided_by_user_id=NEW.created_by_user_id))
   OR
   (NEW.earning_type='bonus' AND EXISTS(SELECT 1 FROM bonus_awards b
    WHERE b.id=NEW.source_id AND b.payroll_period_id=p.id AND b.payroll_period_employee_id=pe.id
     AND b.employee_id=NEW.employee_id AND b.amount_piasters=NEW.amount_piasters
     AND b.created_by_user_id=NEW.created_by_user_id))
  )
)
BEGIN SELECT RAISE(ABORT,'PAYROLL_EARNING_SOURCE_OR_PERIOD_INVALID'); END;

DROP TRIGGER IF EXISTS trg_payroll_lateness_reservation_insert_guard;
CREATE TRIGGER trg_payroll_lateness_reservation_insert_guard
BEFORE INSERT ON payroll_lateness_reservations
WHEN NOT EXISTS(
 SELECT 1
 FROM payroll_periods p
 JOIN payroll_period_employees pe ON pe.id=NEW.payroll_period_employee_id
 JOIN payroll_day_calculations c ON c.id=NEW.payroll_day_calculation_id
 JOIN users u ON u.id=NEW.created_by_user_id
 WHERE p.id=NEW.payroll_period_id AND p.status='open'
  AND pe.payroll_period_id=p.id AND pe.employee_id=NEW.employee_id
  AND c.payroll_period_id=p.id AND c.payroll_period_employee_id=pe.id AND c.employee_id=NEW.employee_id
  AND c.source_hash=NEW.source_hash
  AND EXISTS(SELECT 1 FROM v_effective_permissions p WHERE p.user_id=u.id AND p.permission_key='payroll.write') AND u.is_active=1
  AND json_extract(c.source_snapshot_json,'$.lateness_reservation.status')=NEW.status
  AND (
   (NEW.status='ready'
    AND json_extract(c.source_snapshot_json,'$.lateness_reservation.chargeable_late_minutes')=NEW.chargeable_late_minutes
    AND CAST(json_extract(c.source_snapshot_json,'$.lateness_reservation.deduction_piasters') AS INTEGER)=NEW.amount_piasters)
   OR
   (NEW.status='blocked'
    AND json_extract(c.source_snapshot_json,'$.lateness_reservation.blocker')=NEW.blocker_code)
  )
)
OR (NEW.status='ready' AND (
 (SELECT COALESCE(SUM(d.amount_piasters),0) FROM deduction_ledger d
  WHERE d.payroll_period_employee_id=NEW.payroll_period_employee_id
   AND d.status IN ('pending_supervisor','pending_ops','approved','applied'))
 + NEW.amount_piasters
 >
 (SELECT pe.base_salary_piasters FROM payroll_period_employees pe
  WHERE pe.id=NEW.payroll_period_employee_id AND pe.employee_id=NEW.employee_id
   AND pe.payroll_period_id=NEW.payroll_period_id)
))
BEGIN SELECT RAISE(ABORT,'PAYROLL_LATENESS_RESERVATION_INVALID_OR_CAP_EXCEEDED'); END;

DROP TRIGGER IF EXISTS trg_payroll_roster_manifest_insert_guard;
CREATE TRIGGER trg_payroll_roster_manifest_insert_guard
BEFORE INSERT ON payroll_period_roster_manifests
WHEN NOT EXISTS(
 SELECT 1 FROM payroll_periods p JOIN users u ON u.id=NEW.created_by_user_id
 WHERE p.id=NEW.payroll_period_id AND p.status='open'
  AND EXISTS(SELECT 1 FROM v_effective_permissions p WHERE p.user_id=u.id AND p.permission_key='payroll.write') AND u.is_active=1
  AND NEW.roster_employee_count=(SELECT COUNT(*) FROM payroll_period_roster r WHERE r.payroll_period_id=p.id)
  AND NEW.roster_employee_count>0
  AND length(trim(NEW.roster_request_id))>=8
  AND length(trim(NEW.roster_frozen_at))>=10
)
BEGIN SELECT RAISE(ABORT,'PAYROLL_ROSTER_FREEZE_INVALID'); END;

DROP TRIGGER IF EXISTS trg_payroll_snapshot_insert_ops;
CREATE TRIGGER trg_payroll_snapshot_insert_ops
BEFORE INSERT ON payroll_period_employees
WHEN NEW.created_by_user_id IS NULL
 OR NEW.request_id IS NULL
 OR length(trim(NEW.request_id))<8
 OR NOT EXISTS(
   SELECT 1 FROM users u
   WHERE u.id=NEW.created_by_user_id
    AND EXISTS(SELECT 1 FROM v_effective_permissions p WHERE p.user_id=u.id AND p.permission_key='payroll.write')
    AND u.is_active=1
 )
 OR NOT EXISTS(
   SELECT 1 FROM payroll_periods p
   WHERE p.id=NEW.payroll_period_id AND p.status='open'
 )
BEGIN SELECT RAISE(ABORT,'PAYROLL_SNAPSHOT_OPS_REQUEST_OR_OPEN_PERIOD_REQUIRED'); END;
