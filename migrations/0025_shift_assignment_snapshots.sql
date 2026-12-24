-- Shift assignments must preserve the shift definition used for every date.
ALTER TABLE employee_shift_assignments ADD COLUMN shift_code_snapshot TEXT;
ALTER TABLE employee_shift_assignments ADD COLUMN shift_name_snapshot TEXT;
ALTER TABLE employee_shift_assignments ADD COLUMN start_time_snapshot TEXT;
ALTER TABLE employee_shift_assignments ADD COLUMN end_time_snapshot TEXT;
ALTER TABLE employee_shift_assignments ADD COLUMN grace_minutes_snapshot INTEGER;

UPDATE employee_shift_assignments
SET shift_code_snapshot=(SELECT code FROM shifts WHERE shifts.id=employee_shift_assignments.shift_id),
    shift_name_snapshot=(SELECT name FROM shifts WHERE shifts.id=employee_shift_assignments.shift_id),
    start_time_snapshot=(SELECT start_time FROM shifts WHERE shifts.id=employee_shift_assignments.shift_id),
    end_time_snapshot=(SELECT end_time FROM shifts WHERE shifts.id=employee_shift_assignments.shift_id),
    grace_minutes_snapshot=(SELECT grace_minutes FROM shifts WHERE shifts.id=employee_shift_assignments.shift_id);

DROP TRIGGER IF EXISTS trg_shift_assignment_active_insert;
CREATE TRIGGER trg_shift_assignment_active_insert
BEFORE INSERT ON employee_shift_assignments
WHEN NOT EXISTS(
 SELECT 1 FROM users u
 WHERE u.id=NEW.created_by AND u.role='ops_manager' AND u.is_active=1
)
OR NOT EXISTS(
 SELECT 1 FROM employees e
 WHERE e.id=NEW.employee_id AND e.employment_status='active'
)
OR NOT EXISTS(
 SELECT 1 FROM shifts sh
 WHERE sh.id=NEW.shift_id AND sh.is_active=1
  AND NEW.shift_code_snapshot=sh.code
  AND NEW.shift_name_snapshot=sh.name
  AND NEW.start_time_snapshot=sh.start_time
  AND NEW.end_time_snapshot=sh.end_time
  AND NEW.grace_minutes_snapshot=sh.grace_minutes
)
OR length(NEW.effective_from)<>10
OR date(NEW.effective_from) IS NULL
OR strftime('%Y-%m-%d',julianday(NEW.effective_from))<>NEW.effective_from
OR (NEW.effective_to IS NOT NULL AND (
 length(NEW.effective_to)<>10 OR date(NEW.effective_to) IS NULL
 OR strftime('%Y-%m-%d',julianday(NEW.effective_to))<>NEW.effective_to
 OR NEW.effective_to<NEW.effective_from
))
BEGIN SELECT RAISE(ABORT,'SHIFT_ASSIGNMENT_SOURCE_OR_ACTOR_INVALID'); END;

CREATE TRIGGER IF NOT EXISTS trg_shift_assignment_no_update
BEFORE UPDATE ON employee_shift_assignments
BEGIN SELECT RAISE(ABORT,'SHIFT_ASSIGNMENT_IMMUTABLE'); END;
CREATE TRIGGER IF NOT EXISTS trg_shift_assignment_no_delete
BEFORE DELETE ON employee_shift_assignments
BEGIN SELECT RAISE(ABORT,'SHIFT_ASSIGNMENT_IMMUTABLE'); END;
