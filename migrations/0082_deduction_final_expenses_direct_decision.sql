-- final.expenses: with the expenses switch open and final.expenses granted, the assigned
-- General Supervisor decides the expense himself (pending_supervisor -> approved | rejected)
-- instead of handing it to ops.
--
-- Every trigger below is copied from its LIVE definition (sqlite_master on a database built from
-- the whole chain up to 0081), not from the migration that first introduced it. The live
-- trg_deduction_cap_update comes from 0042 and carries the lateness-reservation block and the
-- salary-cap block; an earlier draft of this migration rebuilt it from 0034 and silently dropped
-- both. The only edit in each copy is the transition list that must now accept the new edge.
--
-- Block-by-block comparison of the four triggers is in docs/decisions/final-expenses-plan.md.
--
-- Order matters: the transition allowlist is recreated LAST so it fires first, which keeps an
-- out-of-workflow transition answering DEDUCTION_TRANSITION_NOT_ALLOWED (tests/d1-*.test 88).

DROP TRIGGER IF EXISTS trg_deduction_cap_update;
CREATE TRIGGER trg_deduction_cap_update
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
   (OLD.status='pending_supervisor' AND NEW.status IN ('pending_ops','approved','rejected','cancelled'))
   OR (OLD.status='pending_ops' AND NEW.status IN ('approved','rejected','cancelled'))
   OR (OLD.status='approved' AND NEW.status IN ('applied','cancelled'))
   OR (OLD.status=NEW.status)
  )
  OR NEW.id<>OLD.id
  OR NEW.created_at<>OLD.created_at
  OR NEW.created_by_user_id<>OLD.created_by_user_id
  OR (
   NEW.status IN ('pending_supervisor','pending_ops','approved','applied')
   AND (
    EXISTS(
     SELECT 1 FROM payroll_day_calculations c
     WHERE c.payroll_period_employee_id=NEW.payroll_period_employee_id
      AND NOT EXISTS(SELECT 1 FROM payroll_lateness_reservations r
       WHERE r.payroll_period_employee_id=c.payroll_period_employee_id AND r.status='ready')
    )
    OR EXISTS(SELECT 1 FROM payroll_lateness_reservations r
     WHERE r.payroll_period_employee_id=NEW.payroll_period_employee_id AND r.status<>'ready')
    OR
    (SELECT COALESCE(SUM(d.amount_piasters),0) FROM deduction_ledger d
     WHERE d.payroll_period_employee_id=NEW.payroll_period_employee_id
      AND d.id<>OLD.id AND d.status IN ('pending_supervisor','pending_ops','approved','applied'))
    + COALESCE((SELECT r.amount_piasters FROM payroll_lateness_reservations r
      WHERE r.payroll_period_employee_id=NEW.payroll_period_employee_id AND r.status='ready'),0)
    + NEW.amount_piasters
    >
    (SELECT pe.base_salary_piasters FROM payroll_period_employees pe
     WHERE pe.id=NEW.payroll_period_employee_id AND pe.employee_id=NEW.employee_id
      AND pe.payroll_period_id=NEW.payroll_period_id)
   )
  )
)
BEGIN SELECT RAISE(ABORT,'DEDUCTION_IMMUTABLE_OR_CAP_OR_PERIOD_CLOSED'); END;

DROP TRIGGER IF EXISTS trg_employee_expense_approved_monthly_cap;
CREATE TRIGGER trg_employee_expense_approved_monthly_cap
BEFORE UPDATE OF status ON deduction_ledger
WHEN OLD.status IN ('pending_ops','pending_supervisor')
 AND NEW.status='approved'
 AND NEW.category='expense'
 AND EXISTS (
   SELECT 1
   FROM expense_requests x
   JOIN expense_request_origin_roles origin
     ON origin.expense_request_id=x.id
    AND origin.created_by_role='employee'
   WHERE x.id=NEW.source_id
     AND x.employee_id=NEW.employee_id
 )
 AND (
   COALESCE((
     SELECT SUM(d.amount_piasters)
     FROM deduction_ledger d
     JOIN expense_request_origin_roles origin
       ON origin.expense_request_id=d.source_id
      AND origin.created_by_role='employee'
     WHERE d.payroll_period_employee_id=NEW.payroll_period_employee_id
       AND d.employee_id=NEW.employee_id
       AND d.category='expense'
       AND d.status IN ('approved','applied')
       AND d.id<>NEW.id
   ),0) + NEW.amount_piasters
 ) > COALESCE((
   SELECT pe.base_salary_piasters
   FROM payroll_period_employees pe
   WHERE pe.id=NEW.payroll_period_employee_id
     AND pe.payroll_period_id=NEW.payroll_period_id
     AND pe.employee_id=NEW.employee_id
 ),-1)
BEGIN
 SELECT RAISE(ABORT,'EMPLOYEE_MONTHLY_APPROVED_EXPENSE_CAP_EXCEEDED');
END;

DROP TRIGGER IF EXISTS trg_deduction_decision_actor;
CREATE TRIGGER trg_deduction_decision_actor
BEFORE UPDATE OF status ON deduction_ledger
WHEN NEW.status=OLD.status
 OR NEW.last_actor_user_id IS NULL
 OR NEW.last_request_id IS NULL
 OR length(trim(NEW.last_request_id))<8
 OR NEW.last_request_id IS OLD.last_request_id
 OR (NEW.last_actor_user_id=OLD.created_by_user_id AND OLD.admin_created<>1)
 OR EXISTS(
   SELECT 1 FROM users actor_user
   WHERE actor_user.id=NEW.last_actor_user_id
    AND actor_user.employee_id=NEW.employee_id
 )
 OR EXISTS(SELECT 1 FROM general_supervisor_identity i WHERE i.supervisor_user_id=NEW.last_actor_user_id AND i.employee_id=NEW.employee_id)
 OR NOT EXISTS(
   SELECT 1 FROM users u
   WHERE u.id=NEW.last_actor_user_id AND u.is_active=1
 )
 OR (
   OLD.status='pending_supervisor'
   AND NEW.status='pending_ops'
   AND NOT EXISTS(
     SELECT 1
     FROM users u
     JOIN employees target ON target.id=NEW.employee_id
     JOIN general_supervisor_assignments gsa ON gsa.supervisor_user_id=u.id AND gsa.employee_id=target.id AND gsa.is_active=1
     JOIN general_supervisor_identity gsi ON gsi.supervisor_user_id=u.id AND gsi.employee_id<>target.id
     WHERE u.id=NEW.last_actor_user_id AND u.role='general_supervisor' AND u.is_active=1
       AND target.employment_status='active'
   )
 )
 OR (
   OLD.status='pending_supervisor'
   AND NEW.status<>'pending_ops'
   AND NOT (
     NEW.status IN ('approved','rejected')
     AND NEW.category='expense'
     AND NEW.last_actor_user_id<>OLD.created_by_user_id
     AND EXISTS(
       SELECT 1
       FROM users u
       JOIN employees target ON target.id=NEW.employee_id
       JOIN general_supervisor_assignments gsa ON gsa.supervisor_user_id=u.id AND gsa.employee_id=target.id AND gsa.is_active=1
       JOIN general_supervisor_identity gsi ON gsi.supervisor_user_id=u.id AND gsi.employee_id<>target.id
       JOIN user_permission_overrides o ON o.user_id=u.id AND o.permission_key='final.expenses' AND o.effect='grant'
       JOIN final_approval_settings s ON s.kind='expenses' AND s.enabled=1
       WHERE u.id=NEW.last_actor_user_id AND u.role='general_supervisor' AND u.is_active=1
         AND target.employment_status='active'
     )
   )
 )
 OR (
   OLD.status='pending_ops'
   AND NEW.status IN ('approved','rejected','cancelled')
   AND NOT EXISTS(
     SELECT 1 FROM users u
     WHERE u.id=NEW.last_actor_user_id AND u.role='ops_manager' AND u.is_active=1
   )
 )
 OR (
   OLD.status='approved'
   AND NEW.status IN ('applied','cancelled')
   AND NOT EXISTS(
     SELECT 1 FROM users u
     WHERE u.id=NEW.last_actor_user_id AND u.role='ops_manager' AND u.is_active=1
   )
 )
 OR OLD.status NOT IN ('pending_supervisor','pending_ops','approved')
 OR (NEW.status IN ('rejected','cancelled') AND length(trim(COALESCE(NEW.decision_reason,'')))<3)
BEGIN SELECT RAISE(ABORT,'DEDUCTION_DECISION_ACTOR_OR_REASON_INVALID'); END;

DROP TRIGGER IF EXISTS trg_deduction_transition_allowlist;
CREATE TRIGGER trg_deduction_transition_allowlist
BEFORE UPDATE OF status ON deduction_ledger
WHEN NOT (
 (OLD.status='pending_supervisor' AND NEW.status IN ('pending_ops','approved','rejected'))
 OR (OLD.status='pending_ops' AND NEW.status IN ('approved','rejected','cancelled'))
 OR (OLD.status='approved' AND NEW.status IN ('applied','cancelled'))
)
BEGIN SELECT RAISE(ABORT,'DEDUCTION_TRANSITION_NOT_ALLOWED'); END;
