-- The extra-shift bypass: with final.extra_shifts (grantable) and the extra_shifts switch open, the
-- supervisor's confirm is the decision instead of a hand-off to ops.
--
-- Nothing was broken in 0041: the ordinary pending_gs -> pending_ops hand-off works, and the earlier
-- suspicion that the guard refused it came from a fixture that was missing rows, not from the guard.
-- This migration only adds one transition; every existing branch is copied unchanged.
--
-- The added branch keeps every rule that matters: the price must be the current catalogue price, the
-- decider is the confirming supervisor himself, he must be assigned to that employee, and he must hold
-- final.extra_shifts while the extra_shifts switch is open.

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
   AND EXISTS(SELECT 1 FROM users u JOIN general_supervisor_assignments gsa ON gsa.supervisor_user_id=u.id AND gsa.employee_id=OLD.employee_id AND gsa.is_active=1 WHERE u.id=NEW.confirmed_by_user_id AND u.role='general_supervisor' AND u.is_active=1)
   AND (NEW.status='pending_ops' OR length(trim(COALESCE(NEW.decision_reason,'')))>=3))
  OR
  (OLD.status='pending_gs' AND NEW.status='approved'
   AND NEW.confirmed_by_user_id IS NOT NULL AND NEW.confirmation_mode='gs_manual' AND NEW.confirmed_at IS NOT NULL
   AND NEW.decided_by_user_id=NEW.confirmed_by_user_id AND NEW.decided_at IS NOT NULL
   AND NEW.decided_by_user_id<>OLD.created_by_user_id
   AND EXISTS(SELECT 1 FROM users u
     JOIN general_supervisor_assignments gsa ON gsa.supervisor_user_id=u.id AND gsa.employee_id=OLD.employee_id AND gsa.is_active=1
     WHERE u.id=NEW.confirmed_by_user_id AND u.is_active=1
      AND EXISTS(SELECT 1 FROM user_permission_overrides o WHERE o.user_id=u.id AND o.permission_key='final.extra_shifts' AND o.effect='grant')
      AND EXISTS(SELECT 1 FROM final_approval_settings s WHERE s.kind='extra_shifts' AND s.enabled=1))
   AND NEW.price_version_id IS NOT NULL AND NEW.amount_piasters>0
   AND EXISTS(SELECT 1 FROM extra_shift_prices ep
     WHERE ep.id=NEW.price_version_id AND ep.catalog_id=NEW.catalog_id
      AND ep.effective_from<=date(NEW.decided_at)
      AND ep.id=(SELECT ep2.id FROM extra_shift_prices ep2
        WHERE ep2.catalog_id=NEW.catalog_id AND ep2.effective_from<=date(NEW.decided_at)
        ORDER BY ep2.effective_from DESC LIMIT 1)
      AND ep.price_piasters=NEW.amount_piasters))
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
