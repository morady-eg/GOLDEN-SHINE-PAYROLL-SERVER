-- Manual attendance is "ops only (or GS with approval)" — the spec's own words in 0065 — and the
-- permission that carries it is attendance.edit, which the user allowed the general supervisor to
-- hold. The 0065 trigger demanded the ops role outright, so a supervisor holding the key was refused
-- by the database after the handler had already said yes.
--
-- The recorder is now whoever holds attendance.edit: the ops role, the general supervisor role (it is
-- in his ceiling), or an explicit grant of the key. A database trigger cannot read the permission
-- table's effective view, so this mirrors it: an active user, one of the two roles whose ceiling has
-- the key, or a live grant row for it.

DROP TRIGGER IF EXISTS trg_attendance_source_insert_guard;
DROP TRIGGER IF EXISTS trg_attendance_source_update_guard;

CREATE TRIGGER trg_attendance_source_insert_guard
BEFORE INSERT ON attendance_days
WHEN NEW.source NOT IN ('gps','supervisor','manual')
 OR (NEW.source='manual' AND NOT EXISTS(
   SELECT 1 FROM users u WHERE u.id=NEW.recorded_by_user_id AND u.is_active=1
    AND (u.role IN ('ops_manager','general_supervisor')
      OR EXISTS(SELECT 1 FROM user_permission_overrides o
                 WHERE o.user_id=u.id AND o.permission_key='attendance.edit' AND o.effect='grant'))))
 OR (NEW.source<>'manual' AND NEW.recorded_by_user_id IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'ATTENDANCE_SOURCE_OR_RECORDER_INVALID'); END;

CREATE TRIGGER trg_attendance_source_update_guard
BEFORE UPDATE OF source,recorded_by_user_id ON attendance_days
WHEN NEW.source NOT IN ('gps','supervisor','manual')
 OR (NEW.source='manual' AND NOT EXISTS(
   SELECT 1 FROM users u WHERE u.id=NEW.recorded_by_user_id AND u.is_active=1
    AND (u.role IN ('ops_manager','general_supervisor')
      OR EXISTS(SELECT 1 FROM user_permission_overrides o
                 WHERE o.user_id=u.id AND o.permission_key='attendance.edit' AND o.effect='grant'))))
 OR (NEW.source<>'manual' AND NEW.recorded_by_user_id IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'ATTENDANCE_SOURCE_OR_RECORDER_INVALID'); END;
