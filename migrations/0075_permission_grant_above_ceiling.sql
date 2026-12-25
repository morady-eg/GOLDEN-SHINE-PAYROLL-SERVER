-- The user's rule: a single-user override must GIVE a permission above the role ceiling, not only
-- take one away. The shipped guards in 0044 refused every grant at the database level, so a grant
-- was a row that looked real and did nothing. This replaces those two guards.
--
-- Still true after this migration:
--   * only an active ops_manager can write an override, never for themselves;
--   * an ops_manager whose own permissions.manage is revoked cannot write one;
--   * the target must be an active user;
--   * every write is audited with its reason (the 0044 audit triggers are untouched);
--   * the money chain and the hand-out/deletion keys can never be granted (NON_GRANTABLE in
--     src/authorization.ts holds the same list, so the API answers before the database has to).

DROP TRIGGER IF EXISTS trg_permission_override_insert_guard;
DROP TRIGGER IF EXISTS trg_permission_override_update_guard;

CREATE TRIGGER trg_permission_override_insert_guard
BEFORE INSERT ON user_permission_overrides
WHEN NEW.effect NOT IN ('revoke','grant')
 OR (NEW.effect='grant' AND NEW.permission_key IN ('payroll.close','payroll.approve','payroll.adjust','users.manage','permissions.manage','employees.manage','expenses.admin'))
 OR NEW.user_id=NEW.changed_by
 OR NOT EXISTS(SELECT 1 FROM users u WHERE u.id=NEW.changed_by AND u.role='ops_manager' AND u.is_active=1)
 OR EXISTS(SELECT 1 FROM user_permission_overrides o WHERE o.user_id=NEW.changed_by AND o.permission_key='permissions.manage' AND o.effect='revoke')
 OR NOT EXISTS(SELECT 1 FROM users u WHERE u.id=NEW.user_id AND u.is_active=1)
BEGIN SELECT RAISE(ABORT,'PERMISSION_OVERRIDE_ACTOR_OR_TARGET_INVALID'); END;

CREATE TRIGGER trg_permission_override_update_guard
BEFORE UPDATE ON user_permission_overrides
WHEN NEW.effect NOT IN ('revoke','grant')
 OR (NEW.effect='grant' AND OLD.effect='grant')
 OR (NEW.effect='grant' AND NEW.permission_key IN ('payroll.close','payroll.approve','payroll.adjust','users.manage','permissions.manage','employees.manage','expenses.admin'))
 OR NEW.user_id<>OLD.user_id
 OR NEW.permission_key<>OLD.permission_key
 OR NEW.user_id=NEW.changed_by
 OR NOT EXISTS(SELECT 1 FROM users u WHERE u.id=NEW.changed_by AND u.role='ops_manager' AND u.is_active=1)
 OR EXISTS(SELECT 1 FROM user_permission_overrides o WHERE o.user_id=NEW.changed_by AND o.permission_key='permissions.manage' AND o.effect='revoke')
 OR NOT EXISTS(SELECT 1 FROM users u WHERE u.id=NEW.user_id AND u.is_active=1)
BEGIN SELECT RAISE(ABORT,'PERMISSION_OVERRIDE_ACTOR_OR_TARGET_INVALID'); END;
