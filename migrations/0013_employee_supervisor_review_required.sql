-- Employee-originated deductions must enter supervisor review.
-- A client or direct SQL caller cannot skip the supervisor handoff by choosing pending_ops.

DROP TRIGGER IF EXISTS trg_deduction_initial_state_actor;
CREATE TRIGGER trg_deduction_initial_state_actor
BEFORE INSERT ON deduction_ledger
WHEN NEW.status NOT IN ('pending_supervisor','pending_ops')
 OR NOT EXISTS (
  SELECT 1
  FROM users u
  WHERE u.id=NEW.created_by_user_id
   AND u.is_active=1
   AND (
    (u.role='employee'
     AND u.employee_id=NEW.employee_id
     AND NEW.status='pending_supervisor')
    OR
    (u.role='general_supervisor'
     AND NEW.status='pending_ops'
     AND EXISTS (
      SELECT 1
      FROM employees target
      JOIN employees supervisor ON supervisor.id=target.supervisor_employee_id
      WHERE target.id=NEW.employee_id
       AND supervisor.id=u.employee_id
       AND target.employment_status='active'
       AND supervisor.employment_status='active'
       AND target.site_id=supervisor.site_id
     ))
    OR
    (u.role='ops_manager' AND NEW.status='pending_ops')
   )
 )
BEGIN SELECT RAISE(ABORT,'DEDUCTION_MUST_START_PENDING_ACTIVE_ACTOR'); END;
