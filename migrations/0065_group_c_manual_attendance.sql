-- Group C: manual attendance (gaps list item 9).
-- Spec (attendance-payroll.md): "Manual attendance: ops only (or GS with approval); can pick a
-- date range (e.g. day 1 to 10) for several employees." and the "نسي" case is recorded at the
-- shift start. Source labels (Instinct's explanation, Dec 5): GPS = the employee punched,
-- مشرف = a supervisor registered it, يدوي = entered by hand from the admin app.

ALTER TABLE attendance_days ADD COLUMN source TEXT NOT NULL DEFAULT 'gps';
ALTER TABLE attendance_days ADD COLUMN source_note TEXT;
ALTER TABLE attendance_days ADD COLUMN recorded_by_user_id TEXT REFERENCES users(id);

CREATE TRIGGER IF NOT EXISTS trg_attendance_source_insert_guard
BEFORE INSERT ON attendance_days
WHEN NEW.source NOT IN ('gps','supervisor','manual')
 OR (NEW.source='manual' AND NOT EXISTS(
   SELECT 1 FROM users u WHERE u.id=NEW.recorded_by_user_id AND u.role='ops_manager' AND u.is_active=1))
 OR (NEW.source<>'manual' AND NEW.recorded_by_user_id IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'ATTENDANCE_SOURCE_OR_RECORDER_INVALID'); END;
