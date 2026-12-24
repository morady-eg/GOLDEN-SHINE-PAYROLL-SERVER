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
    (u.role='employee' AND u.employee_id=NEW.employee_id AND NEW.status='pending_supervisor')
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


DROP TRIGGER IF EXISTS trg_penalty_request_create_guard;
CREATE TRIGGER trg_penalty_request_create_guard
BEFORE INSERT ON penalty_requests
WHEN NOT EXISTS(
 SELECT 1
 FROM payroll_period_employees pe
 JOIN payroll_periods p ON p.id=pe.payroll_period_id
 JOIN employees target ON target.id=NEW.employee_id
 JOIN users actor ON actor.id=NEW.created_by_user_id
 JOIN employees supervisor ON supervisor.id=actor.employee_id
 JOIN penalty_rules r ON r.id=NEW.rule_id
 WHERE pe.id=NEW.payroll_period_employee_id
  AND pe.employee_id=NEW.employee_id
  AND p.status='open'
  AND substr(p.month_key,1,7)=substr(NEW.incident_date,1,7)
  AND target.employment_status='active'
  AND target.hired_at IS NOT NULL
  AND NEW.incident_date>=substr(target.hired_at,1,10)
  AND supervisor.employment_status='active'
  AND target.supervisor_employee_id=supervisor.id
  AND actor.role='general_supervisor'
  AND actor.is_active=1
  AND r.rule_code=NEW.rule_code
  AND r.version=NEW.rule_version
  AND r.amount_piasters=NEW.amount_piasters
  AND NEW.incident_date>=r.effective_from
  AND (r.effective_to IS NULL OR NEW.incident_date<r.effective_to)
  AND NOT EXISTS(
   SELECT 1 FROM penalty_rules newer
   WHERE newer.rule_code=r.rule_code
    AND newer.effective_from>r.effective_from
    AND newer.effective_from<=NEW.incident_date
  )
)
BEGIN SELECT RAISE(ABORT,'PENALTY_SOURCE_ACTOR_SCOPE_RULE_OR_PERIOD_INVALID'); END;

DROP TRIGGER IF EXISTS trg_extra_shift_request_insert_guard;
CREATE TRIGGER trg_extra_shift_request_insert_guard
BEFORE INSERT ON extra_shift_requests
WHEN NOT EXISTS(
 SELECT 1
 FROM payroll_periods p
 JOIN payroll_period_employees pe ON pe.payroll_period_id=p.id
 JOIN employees e ON e.id=NEW.employee_id
 JOIN users actor ON actor.id=NEW.created_by_user_id AND actor.is_active=1
 JOIN extra_shift_catalog c ON c.id=NEW.catalog_id AND c.is_active=1
 WHERE p.id=NEW.payroll_period_id AND p.status='open'
  AND p.month_key=substr(NEW.application_date,1,7)
  AND pe.id=NEW.payroll_period_employee_id AND pe.employee_id=e.id
  AND e.employment_status='active'
  AND (
   (NEW.source_kind='employee' AND actor.role='employee' AND actor.employee_id=e.id
    AND NEW.created_by_role='employee' AND NEW.status='pending_gs'
    AND NEW.confirmed_by_user_id IS NULL AND NEW.confirmation_mode IS NULL AND NEW.confirmed_at IS NULL)
   OR
   (NEW.source_kind='gs_on_behalf' AND actor.role='general_supervisor'
    AND NEW.created_by_role='general_supervisor' AND NEW.status='pending_ops'
    AND NEW.confirmed_by_user_id=actor.id AND NEW.confirmation_mode='gs_creator_auto'
    AND NEW.confirmed_at IS NOT NULL
    AND EXISTS(SELECT 1 FROM employees sup WHERE sup.id=actor.employee_id
      AND sup.employment_status='active' AND sup.id=e.supervisor_employee_id))
  )
)
BEGIN SELECT RAISE(ABORT,'EXTRA_SHIFT_REQUEST_ACTOR_SCOPE_OR_PERIOD_INVALID'); END;

DROP TRIGGER IF EXISTS trg_extra_shift_request_transition_guard;
CREATE TRIGGER trg_extra_shift_request_transition_guard
BEFORE UPDATE ON extra_shift_requests
WHEN NEW.id<>OLD.id OR NEW.payroll_period_id<>OLD.payroll_period_id
 OR NEW.payroll_period_employee_id<>OLD.payroll_period_employee_id OR NEW.employee_id<>OLD.employee_id
 OR NEW.catalog_id<>OLD.catalog_id OR NEW.application_date<>OLD.application_date
 OR NEW.source_kind<>OLD.source_kind OR NEW.created_by_user_id<>OLD.created_by_user_id
 OR NEW.created_by_role<>OLD.created_by_role OR NEW.request_id<>OLD.request_id OR NEW.created_at<>OLD.created_at
 OR NOT (
  (OLD.status='pending_gs' AND NEW.status IN ('pending_ops','rejected_gs')
   AND NEW.confirmed_by_user_id IS NOT NULL AND NEW.confirmation_mode='gs_manual' AND NEW.confirmed_at IS NOT NULL
   AND NEW.decided_by_user_id IS NULL AND NEW.price_version_id IS NULL AND NEW.amount_piasters IS NULL
   AND EXISTS(SELECT 1 FROM users u JOIN employees sup ON sup.id=u.employee_id
    JOIN employees e ON e.id=OLD.employee_id
    WHERE u.id=NEW.confirmed_by_user_id AND u.role='general_supervisor' AND u.is_active=1
     AND sup.employment_status='active' AND sup.id=e.supervisor_employee_id)
   AND (NEW.status='pending_ops' OR length(trim(COALESCE(NEW.decision_reason,'')))>=3))
  OR
  (OLD.status='pending_ops' AND NEW.status IN ('approved','rejected_ops')
   AND NEW.confirmed_by_user_id=OLD.confirmed_by_user_id AND NEW.confirmation_mode=OLD.confirmation_mode
   AND NEW.confirmed_at=OLD.confirmed_at
   AND NEW.decided_by_user_id IS NOT NULL AND NEW.decided_at IS NOT NULL
   AND NEW.decided_by_user_id<>OLD.created_by_user_id
   AND EXISTS(SELECT 1 FROM users u WHERE u.id=NEW.decided_by_user_id AND u.role='ops_manager' AND u.is_active=1
     AND (u.employee_id IS NULL OR u.employee_id<>OLD.employee_id))
   AND (NEW.status='approved'
    AND NEW.price_version_id IS NOT NULL AND NEW.amount_piasters>0
    AND EXISTS(SELECT 1 FROM extra_shift_prices ep
      WHERE ep.id=NEW.price_version_id AND ep.catalog_id=NEW.catalog_id
       AND ep.effective_from<=date(NEW.decided_at)
       AND ep.id=(SELECT ep2.id FROM extra_shift_prices ep2
         WHERE ep2.catalog_id=NEW.catalog_id AND ep2.effective_from<=date(NEW.decided_at)
         ORDER BY ep2.effective_from DESC LIMIT 1)
       AND ep.price_piasters=NEW.amount_piasters)
    OR NEW.status='rejected_ops' AND NEW.price_version_id IS NULL AND NEW.amount_piasters IS NULL
     AND length(trim(COALESCE(NEW.decision_reason,'')))>=3)
  )
 )
BEGIN SELECT RAISE(ABORT,'EXTRA_SHIFT_TRANSITION_ACTOR_OR_PRICE_INVALID'); END;
