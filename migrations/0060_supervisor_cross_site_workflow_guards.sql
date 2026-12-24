-- Remove legacy same-site authorization from supervisor-originated workflows.
-- A general supervisor's authority follows the reporting line across sites.

DROP TRIGGER IF EXISTS trg_weekly_rest_requester_role;
CREATE TRIGGER trg_weekly_rest_requester_role
BEFORE INSERT ON weekly_rest_requests
WHEN NEW.status<>'pending_ops'
 OR NEW.decided_by_user_id IS NOT NULL
 OR NEW.decided_at IS NOT NULL
 OR NOT EXISTS (
  SELECT 1 FROM users u
  WHERE u.id=NEW.requested_by_user_id AND u.role=NEW.requested_by_role AND u.is_active=1
   AND (
    (u.role='employee' AND u.employee_id=NEW.employee_id AND NEW.status='pending_supervisor')
    OR
    (u.role='general_supervisor' AND EXISTS (
      SELECT 1 FROM employees target
      JOIN employees supervisor ON supervisor.id=target.supervisor_employee_id
      WHERE target.id=NEW.employee_id AND supervisor.id=u.employee_id
       AND target.employment_status='active' AND supervisor.employment_status='active'
    ))
   )
 )
BEGIN SELECT RAISE(ABORT,'INVALID_WEEKLY_REST_REQUESTER'); END;

DROP TRIGGER IF EXISTS trg_deduction_initial_state_actor;
CREATE TRIGGER trg_deduction_initial_state_actor
BEFORE INSERT ON deduction_ledger
WHEN NEW.status NOT IN ('pending_supervisor','pending_ops')
 OR NOT EXISTS (
  SELECT 1 FROM users u
  WHERE u.id=NEW.created_by_user_id AND u.is_active=1
   AND (
    (u.role='employee' AND u.employee_id=NEW.employee_id)
    OR
    (u.role='general_supervisor' AND NEW.status='pending_ops' AND EXISTS (
      SELECT 1 FROM employees target
      JOIN employees supervisor ON supervisor.id=target.supervisor_employee_id
      WHERE target.id=NEW.employee_id
       AND supervisor.id=u.employee_id
       AND target.employment_status='active'
       AND supervisor.employment_status='active'
    ))
    OR
    (u.role='ops_manager' AND NEW.status='pending_ops')
   )
 )
BEGIN SELECT RAISE(ABORT,'DEDUCTION_MUST_START_PENDING_ACTIVE_ACTOR'); END;

DROP TRIGGER IF EXISTS trg_deduction_decision_actor;
CREATE TRIGGER trg_deduction_decision_actor
BEFORE UPDATE OF status ON deduction_ledger
WHEN NEW.status=OLD.status
 OR NEW.last_actor_user_id IS NULL
 OR NEW.last_request_id IS NULL
 OR length(trim(NEW.last_request_id))<8
 OR NEW.last_request_id IS OLD.last_request_id
 OR NEW.last_actor_user_id=OLD.created_by_user_id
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
     JOIN employees supervisor ON supervisor.id=u.employee_id
     JOIN employees target ON target.id=NEW.employee_id
     WHERE u.id=NEW.last_actor_user_id
       AND u.role='general_supervisor'
       AND supervisor.employment_status='active'
       AND target.employment_status='active'
       AND target.supervisor_employee_id=supervisor.id
   )
 )
 OR (
   OLD.status='pending_supervisor'
   AND NEW.status<>'pending_ops'
 )
 OR (
   OLD.status='pending_ops'
   AND NEW.status IN ('approved','rejected','cancelled')
   AND NOT EXISTS(
     SELECT 1 FROM users u
     WHERE u.id=NEW.last_actor_user_id
       AND u.role='ops_manager' AND u.is_active=1
   )
 )
 OR (
   OLD.status='approved'
   AND NEW.status IN ('applied','cancelled')
   AND NOT EXISTS(
     SELECT 1 FROM users u
     WHERE u.id=NEW.last_actor_user_id
       AND u.role='ops_manager' AND u.is_active=1
   )
 )
 OR (
   OLD.status NOT IN ('pending_supervisor','pending_ops','approved')
 )
 OR (NEW.status IN ('rejected','cancelled') AND length(trim(COALESCE(NEW.decision_reason,'')))<3)
BEGIN SELECT RAISE(ABORT,'DEDUCTION_DECISION_ACTOR_OR_REASON_INVALID'); END;
