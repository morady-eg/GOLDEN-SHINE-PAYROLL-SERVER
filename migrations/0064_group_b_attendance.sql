-- Group B: attendance that follows the spec.
--
-- Items 6, 7, 8, 10, 11, 12 of the gaps list. Spec lines:
--  * "any employee can check in at any registered company site, never outside them"
--    (attendance-payroll.md, 15 Dec; refusal only outside every company site, 19 Dec).
--  * "a check-in when no site shift window is open is still recorded — nobody is locked out —
--    but flagged محتاج مراجعة" (15 Dec).
--  * "GPS accuracy up to 100 m plus 75 m tolerance" (28 Nov).
--  * check-in window 15 min before the shift start until 3 hours after it (15 Dec).
--  * "Grace 15 min … ops alone edits them, for one site, a chosen group of sites, or all"
--    (new-server.md, 20 Dec).
--
-- Grace becomes data instead of a constant. A row is either the company-wide setting or a
-- per-site one; the newest row that applies to the work date wins, site before company, and
-- 15 minutes is the default when nothing has been set.

CREATE TABLE IF NOT EXISTS attendance_grace_settings (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL CHECK (scope IN ('all','site')),
  site_id TEXT REFERENCES sites(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  grace_minutes INTEGER NOT NULL CHECK (grace_minutes BETWEEN 0 AND 180),
  effective_from TEXT NOT NULL CHECK (length(effective_from)=10 AND date(effective_from)=effective_from),
  created_by_user_id TEXT NOT NULL REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  request_id TEXT NOT NULL CHECK (length(trim(request_id))>=8),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK ((scope='all' AND site_id IS NULL) OR (scope='site' AND site_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_attendance_grace_lookup ON attendance_grace_settings(scope,site_id,effective_from DESC);

CREATE TRIGGER IF NOT EXISTS trg_attendance_grace_insert_guard
BEFORE INSERT ON attendance_grace_settings
WHEN NOT EXISTS(
  SELECT 1 FROM users u
  WHERE u.id=NEW.created_by_user_id AND u.role='ops_manager' AND u.is_active=1
)
OR (NEW.scope='site' AND NOT EXISTS(SELECT 1 FROM sites s WHERE s.id=NEW.site_id))
BEGIN SELECT RAISE(ABORT,'ATTENDANCE_GRACE_ACTOR_OR_SITE_INVALID'); END;

CREATE TRIGGER IF NOT EXISTS trg_attendance_grace_no_update
BEFORE UPDATE ON attendance_grace_settings
BEGIN SELECT RAISE(ABORT,'ATTENDANCE_GRACE_IMMUTABLE'); END;

CREATE TRIGGER IF NOT EXISTS trg_attendance_grace_no_delete
BEFORE DELETE ON attendance_grace_settings
BEGIN SELECT RAISE(ABORT,'ATTENDANCE_GRACE_IMMUTABLE'); END;

CREATE TRIGGER IF NOT EXISTS trg_attendance_grace_audit
AFTER INSERT ON attendance_grace_settings
BEGIN
 INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,after_json,request_id)
 SELECT lower(hex(randomblob(16))),u.id,u.role,'attendance.grace_set','attendance_grace_settings',NEW.id,
  json_object('scope',NEW.scope,'site_id',NEW.site_id,'grace_minutes',NEW.grace_minutes,'effective_from',NEW.effective_from),
  NEW.request_id
 FROM users u WHERE u.id=NEW.created_by_user_id;
END;

-- 0008 refused a punch whose site was not the employee's own site. The spec allows any
-- registered company site; the database now only requires the recorded site to exist and be
-- active. "Outside every company site" is refused by the Worker before anything is written.
DROP TRIGGER IF EXISTS trg_attendance_site_matches_employee;
CREATE TRIGGER IF NOT EXISTS trg_attendance_site_matches_employee
BEFORE INSERT ON attendance_days
WHEN NOT EXISTS (SELECT 1 FROM sites WHERE id=NEW.site_id AND is_active=1)
BEGIN SELECT RAISE(ABORT,'ATTENDANCE_SITE_INVALID'); END;
