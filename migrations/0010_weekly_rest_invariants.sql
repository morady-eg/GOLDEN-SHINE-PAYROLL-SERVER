-- Tighten weekly-rest invariants at the database boundary, not only in Worker code.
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
    (u.role='employee' AND u.employee_id=NEW.employee_id)
    OR
    (u.role='general_supervisor' AND EXISTS (
      SELECT 1 FROM employees target
      JOIN employees supervisor ON supervisor.id=target.supervisor_employee_id
      WHERE target.id=NEW.employee_id AND supervisor.id=u.employee_id
       AND target.employment_status='active' AND supervisor.employment_status='active'
       AND target.site_id=supervisor.site_id
    ))
   )
 )
BEGIN SELECT RAISE(ABORT,'INVALID_WEEKLY_REST_REQUESTER'); END;

DROP TRIGGER IF EXISTS trg_weekly_rest_decision_ops;
CREATE TRIGGER trg_weekly_rest_decision_ops
BEFORE UPDATE OF status,decided_by_user_id,decided_at ON weekly_rest_requests
WHEN OLD.status<>'pending_ops'
 OR NEW.status NOT IN ('approved','rejected')
 OR NEW.decided_by_user_id=NEW.requested_by_user_id
 OR NOT EXISTS (
  SELECT 1 FROM users u
  WHERE u.id=NEW.decided_by_user_id AND u.role='ops_manager' AND u.is_active=1
 )
BEGIN SELECT RAISE(ABORT,'WEEKLY_REST_OPS_DECISION_REQUIRED'); END;
