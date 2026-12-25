-- Restore the monthly deduction reservation cap and close linked-employee self-approval paths.
-- The cap includes pending/approved/applied expense and penalty reservations plus
-- the immutable, server-calculated lateness reservation for this payroll employee.

DROP TRIGGER IF EXISTS trg_deduction_cap_insert;
CREATE TRIGGER trg_deduction_cap_insert
BEFORE INSERT ON deduction_ledger
WHEN NEW.status IN ('pending_supervisor','pending_ops','approved','applied')
 AND (
  NOT EXISTS(SELECT 1 FROM payroll_periods p WHERE p.id=NEW.payroll_period_id AND p.status='open')
  OR EXISTS(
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
    AND d.status IN ('pending_supervisor','pending_ops','approved','applied'))
  + COALESCE((SELECT r.amount_piasters FROM payroll_lateness_reservations r
    WHERE r.payroll_period_employee_id=NEW.payroll_period_employee_id AND r.status='ready'),0)
  + NEW.amount_piasters
  >
  (SELECT pe.base_salary_piasters FROM payroll_period_employees pe
   WHERE pe.id=NEW.payroll_period_employee_id AND pe.employee_id=NEW.employee_id
    AND pe.payroll_period_id=NEW.payroll_period_id)
 )
BEGIN SELECT RAISE(ABORT,'DEDUCTION_CAP_OR_PERIOD_CLOSED'); END;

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

-- An Ops account linked to the target employee is still that employee for
-- self-approval purposes, even when a different user account created the request.
DROP TRIGGER IF EXISTS trg_deduction_decision_actor;
CREATE TRIGGER trg_deduction_decision_actor
BEFORE UPDATE OF status ON deduction_ledger
WHEN NEW.status=OLD.status
 OR NEW.last_actor_user_id IS NULL
 OR NEW.last_request_id IS NULL
 OR length(trim(NEW.last_request_id))<8
 OR NEW.last_request_id IS OLD.last_request_id
 OR NEW.last_actor_user_id=OLD.created_by_user_id
 OR EXISTS(
   SELECT 1 FROM users actor_user
   WHERE actor_user.id=NEW.last_actor_user_id
    AND actor_user.employee_id=NEW.employee_id
 )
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
     WHERE u.id=NEW.last_actor_user_id AND u.role='general_supervisor' AND u.is_active=1
       AND target.employment_status='active'
   )
 )
 OR (OLD.status='pending_supervisor' AND NEW.status<>'pending_ops')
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

-- Weekly-rest decisions are also forbidden for an Ops account linked to the
-- employee whose request is being decided.
DROP TRIGGER IF EXISTS trg_weekly_rest_decision_ops;
CREATE TRIGGER trg_weekly_rest_decision_ops
BEFORE UPDATE OF status,decided_by_user_id,decided_at ON weekly_rest_requests
WHEN OLD.status<>'pending_ops'
 OR NEW.status NOT IN ('approved','rejected')
 OR NEW.decided_by_user_id=NEW.requested_by_user_id
 OR EXISTS(
   SELECT 1 FROM users actor_user
   WHERE actor_user.id=NEW.decided_by_user_id
    AND actor_user.employee_id=NEW.employee_id
 )
 OR NOT EXISTS(
   SELECT 1 FROM users u
   WHERE u.id=NEW.decided_by_user_id AND u.role='ops_manager' AND u.is_active=1
 )
BEGIN SELECT RAISE(ABORT,'WEEKLY_REST_OPS_DECISION_REQUIRED'); END;

-- Assignment removal is a soft state transition with audit metadata, never DELETE.
CREATE TRIGGER IF NOT EXISTS trg_gs_assignment_no_delete
BEFORE DELETE ON general_supervisor_assignments
BEGIN SELECT RAISE(ABORT,'GS_ASSIGNMENT_SOFT_DELETE_REQUIRED'); END;

-- Employee accounts must identify the employee they serve. Standalone roles
-- (including general supervisors) retain employee_id NULL.
CREATE TRIGGER IF NOT EXISTS trg_employee_user_link_insert
BEFORE INSERT ON users
WHEN NEW.role='employee' AND (
 NEW.employee_id IS NULL
 OR NOT EXISTS(SELECT 1 FROM employees e WHERE e.id=NEW.employee_id AND e.employment_status='active')
)
BEGIN SELECT RAISE(ABORT,'EMPLOYEE_USER_ACTIVE_LINK_REQUIRED'); END;

CREATE TRIGGER IF NOT EXISTS trg_employee_user_link_update
BEFORE UPDATE OF role,employee_id ON users
WHEN NEW.role='employee' AND (
 NEW.employee_id IS NULL
 OR NOT EXISTS(SELECT 1 FROM employees e WHERE e.id=NEW.employee_id AND e.employment_status='active')
)
BEGIN SELECT RAISE(ABORT,'EMPLOYEE_USER_ACTIVE_LINK_REQUIRED'); END;
