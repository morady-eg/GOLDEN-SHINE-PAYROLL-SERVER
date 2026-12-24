-- Attendance foundation: geofences, shifts, effective assignments and daily punch records.
ALTER TABLE sites ADD COLUMN latitude REAL;
ALTER TABLE sites ADD COLUMN longitude REAL;
ALTER TABLE sites ADD COLUMN geofence_radius_m INTEGER NOT NULL DEFAULT 150 CHECK (geofence_radius_m BETWEEN 50 AND 1000);
ALTER TABLE sites ADD COLUMN timezone TEXT NOT NULL DEFAULT 'Africa/Cairo';

CREATE TABLE IF NOT EXISTS shifts (
 id TEXT PRIMARY KEY,
 code TEXT NOT NULL UNIQUE,
 name TEXT NOT NULL,
 start_time TEXT NOT NULL CHECK (start_time GLOB '[0-2][0-9]:[0-5][0-9]'),
 end_time TEXT NOT NULL CHECK (end_time GLOB '[0-2][0-9]:[0-5][0-9]'),
 grace_minutes INTEGER NOT NULL DEFAULT 0 CHECK (grace_minutes BETWEEN 0 AND 180),
 is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CHECK (start_time < '24:00' AND end_time < '24:00')
);
CREATE TABLE IF NOT EXISTS employee_shift_assignments (
 id TEXT PRIMARY KEY,
 employee_id TEXT NOT NULL REFERENCES employees(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 shift_id TEXT NOT NULL REFERENCES shifts(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 effective_from TEXT NOT NULL CHECK (length(effective_from)=10),
 effective_to TEXT CHECK (effective_to IS NULL OR (length(effective_to)=10 AND effective_to>=effective_from)),
 created_by TEXT NOT NULL REFERENCES users(id),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_shift_assignments_employee_dates
 ON employee_shift_assignments(employee_id,effective_from,effective_to);
CREATE TABLE IF NOT EXISTS attendance_days (
 id TEXT PRIMARY KEY,
 employee_id TEXT NOT NULL REFERENCES employees(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 work_date TEXT NOT NULL CHECK (length(work_date)=10),
 shift_id TEXT NOT NULL REFERENCES shifts(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 shift_start_snapshot TEXT NOT NULL,
 shift_end_snapshot TEXT NOT NULL,
 grace_minutes_snapshot INTEGER NOT NULL,
 site_id TEXT NOT NULL REFERENCES sites(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 clock_in_at TEXT,
 clock_out_at TEXT,
 in_latitude REAL,
 in_longitude REAL,
 in_accuracy_m REAL,
 out_latitude REAL,
 out_longitude REAL,
 out_accuracy_m REAL,
 distance_in_m REAL,
 distance_out_m REAL,
 late_minutes INTEGER NOT NULL DEFAULT 0 CHECK (late_minutes>=0),
 status TEXT NOT NULL CHECK (status IN ('in_progress','accepted','pending_review','rejected')),
 review_reason TEXT,
 reviewed_by TEXT REFERENCES users(id),
 reviewed_at TEXT,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(employee_id,work_date),
 CHECK (clock_out_at IS NULL OR clock_in_at IS NOT NULL),
 CHECK (clock_out_at IS NULL OR clock_out_at>clock_in_at)
);
CREATE INDEX IF NOT EXISTS idx_attendance_site_date ON attendance_days(site_id,work_date,status);
CREATE INDEX IF NOT EXISTS idx_attendance_employee_date ON attendance_days(employee_id,work_date DESC);

CREATE TRIGGER IF NOT EXISTS trg_shift_assignment_active_insert
BEFORE INSERT ON employee_shift_assignments
WHEN NOT EXISTS (SELECT 1 FROM employees WHERE id=NEW.employee_id AND employment_status='active')
 OR NOT EXISTS (SELECT 1 FROM shifts WHERE id=NEW.shift_id AND is_active=1)
BEGIN SELECT RAISE(ABORT,'INVALID_SHIFT_ASSIGNMENT'); END;
CREATE TRIGGER IF NOT EXISTS trg_shift_assignment_no_overlap
BEFORE INSERT ON employee_shift_assignments
WHEN EXISTS (
 SELECT 1 FROM employee_shift_assignments a
 WHERE a.employee_id=NEW.employee_id
 AND COALESCE(a.effective_to,'9999-12-31')>=NEW.effective_from
 AND COALESCE(NEW.effective_to,'9999-12-31')>=a.effective_from
)
BEGIN SELECT RAISE(ABORT,'SHIFT_ASSIGNMENT_OVERLAP'); END;
CREATE TRIGGER IF NOT EXISTS trg_attendance_site_matches_employee
BEFORE INSERT ON attendance_days
WHEN NOT EXISTS (SELECT 1 FROM employees WHERE id=NEW.employee_id AND site_id=NEW.site_id)
BEGIN SELECT RAISE(ABORT,'ATTENDANCE_SITE_MISMATCH'); END;
