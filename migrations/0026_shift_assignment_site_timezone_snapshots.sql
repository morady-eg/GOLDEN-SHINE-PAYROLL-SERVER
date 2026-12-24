-- Preserve the site and IANA timezone used when a shift is assigned.
ALTER TABLE employee_shift_assignments ADD COLUMN site_id_snapshot TEXT REFERENCES sites(id) ON UPDATE RESTRICT ON DELETE RESTRICT;
ALTER TABLE employee_shift_assignments ADD COLUMN timezone_snapshot TEXT;
ALTER TABLE employee_shift_assignments ADD COLUMN snapshot_provenance TEXT NOT NULL DEFAULT 'legacy_backfill'
 CHECK(snapshot_provenance IN ('legacy_backfill','captured_at_assignment'));

UPDATE employee_shift_assignments
SET site_id_snapshot=(SELECT e.site_id FROM employees e WHERE e.id=employee_shift_assignments.employee_id),
    timezone_snapshot=(SELECT s.timezone FROM employees e JOIN sites s ON s.id=e.site_id WHERE e.id=employee_shift_assignments.employee_id);

DROP TRIGGER IF EXISTS trg_shift_assignment_active_insert;
CREATE TRIGGER trg_shift_assignment_active_insert
BEFORE INSERT ON employee_shift_assignments
WHEN NOT EXISTS(
 SELECT 1 FROM users u
 WHERE u.id=NEW.created_by AND u.role='ops_manager' AND u.is_active=1
)
OR NOT EXISTS(
 SELECT 1 FROM employees e
 JOIN sites s ON s.id=e.site_id
 WHERE e.id=NEW.employee_id AND e.employment_status='active'
  AND NEW.site_id_snapshot=e.site_id
  AND NEW.timezone_snapshot=s.timezone
  AND length(trim(NEW.timezone_snapshot)) BETWEEN 1 AND 80
)
OR NEW.snapshot_provenance<>'captured_at_assignment'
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
