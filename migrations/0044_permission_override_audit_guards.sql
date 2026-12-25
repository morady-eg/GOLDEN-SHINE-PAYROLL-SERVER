-- Permission overrides are constrained by the target role ceiling and are always audited.
ALTER TABLE user_permission_overrides ADD COLUMN request_id TEXT;

CREATE TRIGGER trg_permission_override_insert_guard
BEFORE INSERT ON user_permission_overrides
WHEN NEW.effect<>'revoke'
 OR NEW.user_id=NEW.changed_by
 OR NOT EXISTS(SELECT 1 FROM users u WHERE u.id=NEW.changed_by AND u.role='ops_manager' AND u.is_active=1)
 OR EXISTS(SELECT 1 FROM user_permission_overrides o WHERE o.user_id=NEW.changed_by AND o.permission_key='permissions.manage' AND o.effect='revoke')
 OR NOT EXISTS(SELECT 1 FROM users u WHERE u.id=NEW.user_id AND u.is_active=1)
BEGIN SELECT RAISE(ABORT,'PERMISSION_OVERRIDE_ACTOR_OR_TARGET_INVALID'); END;

CREATE TRIGGER trg_permission_override_update_guard
BEFORE UPDATE ON user_permission_overrides
WHEN NEW.effect NOT IN ('revoke','grant')
 OR (NEW.effect='grant' AND OLD.effect<>'revoke')
 OR NEW.user_id<>OLD.user_id
 OR NEW.permission_key<>OLD.permission_key
 OR NEW.user_id=NEW.changed_by
 OR NOT EXISTS(SELECT 1 FROM users u WHERE u.id=NEW.changed_by AND u.role='ops_manager' AND u.is_active=1)
 OR EXISTS(SELECT 1 FROM user_permission_overrides o WHERE o.user_id=NEW.changed_by AND o.permission_key='permissions.manage' AND o.effect='revoke')
 OR NOT EXISTS(SELECT 1 FROM users u WHERE u.id=NEW.user_id AND u.is_active=1)
BEGIN SELECT RAISE(ABORT,'PERMISSION_OVERRIDE_ACTOR_OR_TARGET_INVALID'); END;

CREATE TRIGGER trg_permission_override_no_delete
BEFORE DELETE ON user_permission_overrides
BEGIN SELECT RAISE(ABORT,'PERMISSION_OVERRIDE_DELETE_FORBIDDEN'); END;

CREATE TRIGGER trg_permission_override_insert_audit
AFTER INSERT ON user_permission_overrides
BEGIN
 INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,before_json,after_json,reason,request_id)
 SELECT lower(hex(randomblob(16))),NEW.changed_by,u.role,'user_permission_override.created',
  'user_permission_override',NEW.user_id||':'||NEW.permission_key,NULL,
  json_object('permission_key',NEW.permission_key,'effect',NEW.effect,'target_role',
   (SELECT role FROM users WHERE id=NEW.user_id)),NEW.reason,
  COALESCE(NEW.request_id,lower(hex(randomblob(16))))
 FROM users u WHERE u.id=NEW.changed_by;
END;

CREATE TRIGGER trg_permission_override_update_audit
AFTER UPDATE ON user_permission_overrides
BEGIN
 INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,before_json,after_json,reason,request_id)
 SELECT lower(hex(randomblob(16))),NEW.changed_by,u.role,'user_permission_override.updated',
  'user_permission_override',NEW.user_id||':'||NEW.permission_key,
  json_object('permission_key',OLD.permission_key,'effect',OLD.effect,'reason',OLD.reason),
  json_object('permission_key',NEW.permission_key,'effect',NEW.effect,'target_role',
   (SELECT role FROM users WHERE id=NEW.user_id)),NEW.reason,
  COALESCE(NEW.request_id,lower(hex(randomblob(16))))
 FROM users u WHERE u.id=NEW.changed_by;
END;
