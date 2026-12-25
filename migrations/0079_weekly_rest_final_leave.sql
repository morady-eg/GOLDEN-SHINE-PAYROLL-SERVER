-- Weekly leave was ops-only in the database too (0009: trg_weekly_rest_decision_ops demanded an
-- ops_manager decider), so a general supervisor holding the leave bypass was refused after the
-- handler had accepted his decision.
--
-- The decider is now ops, or a user who holds final.leave with the leave switch open. The switch is
-- the second half of the rule on purpose: closing it stops every bypass at once, without editing
-- anybody's permissions.

DROP TRIGGER IF EXISTS trg_weekly_rest_decision_ops;

CREATE TRIGGER trg_weekly_rest_decision_ops
BEFORE UPDATE OF status,decided_by_user_id,decided_at ON weekly_rest_requests
WHEN NEW.status IN ('approved','rejected')
 AND NOT EXISTS(
  SELECT 1 FROM users u WHERE u.id=NEW.decided_by_user_id AND u.is_active=1
   AND (u.role='ops_manager'
     OR (EXISTS(SELECT 1 FROM user_permission_overrides o
                 WHERE o.user_id=u.id AND o.permission_key='final.leave' AND o.effect='grant')
       AND EXISTS(SELECT 1 FROM final_approval_settings s WHERE s.kind='leave' AND s.enabled=1))))
BEGIN SELECT RAISE(ABORT,'WEEKLY_REST_OPS_DECISION_REQUIRED'); END;
