-- Restore, in each ceiling, what the old server gave that role by name.
--
-- The reserved list blocks an individual grant; it does not decide what a role's ceiling holds. So a
-- key the old role had stays in its ceiling and stays reserved: the role keeps the capability, and
-- nobody can hand it to anyone else.
--
--  - general_supervisor: attendance_rules_read, app errors (ops|gm|gs in the old server).
--  - gm: attendance_rules_read, app errors, app releases, the national id, the device list, the rest
--    cancellation list, and settings read (settings_read in the old server).
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES
 ('ops_manager','attendance.rules.read'),
 ('ops_manager','app.errors.read'),
 ('general_supervisor','attendance.rules.read'),
 ('general_supervisor','app.errors.read'),
 ('gm','attendance.rules.read'),
 ('gm','app.errors.read'),
 ('gm','app.releases'),
 ('gm','audit.identity.read'),
 ('gm','devices.manage'),
 ('gm','weekly_rest.manage'),
 ('gm','permissions.read');

INSERT OR IGNORE INTO reserved_permissions(permission_key) VALUES
 ('attendance.rules.read'),
 ('app.errors.read');
