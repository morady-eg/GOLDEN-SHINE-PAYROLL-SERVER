-- The employee app's own routes: a preview before punching, an objection against one recorded day,
-- the employee's own device list, and an app error log. Nothing here changes a payroll figure; the
-- objection only moves a day to review, and a day under review counts in nothing.

-- A device the employee removed himself. It cannot be written on the devices row: trg_device_decision_guard
-- only accepts a status change decided by ops, and a self-removal is neither an approval nor a block.
-- So the removal is its own record, the device row keeps the decision ops made, and every session on
-- the device is revoked when it is removed.
CREATE TABLE IF NOT EXISTS device_removals (
 device_id TEXT PRIMARY KEY REFERENCES devices(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 user_id TEXT NOT NULL REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 removed_by_user_id TEXT NOT NULL REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 removed_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS attendance_objections (
 id TEXT PRIMARY KEY,
 attendance_day_id TEXT NOT NULL REFERENCES attendance_days(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 employee_id TEXT NOT NULL REFERENCES employees(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 punch_id TEXT,
 reason TEXT NOT NULL CHECK(length(trim(reason)) BETWEEN 3 AND 500),
 status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','accepted','rejected')),
 created_by_user_id TEXT NOT NULL REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 request_id TEXT NOT NULL UNIQUE CHECK(length(trim(request_id))>=8),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 decided_by_user_id TEXT REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 decided_at TEXT,
 decision_reason TEXT,
 CHECK((status='open' AND decided_by_user_id IS NULL AND decided_at IS NULL) OR (status<>'open' AND decided_by_user_id IS NOT NULL AND decided_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_attendance_objections_employee ON attendance_objections(employee_id,created_at);
CREATE INDEX IF NOT EXISTS idx_attendance_objections_day ON attendance_objections(attendance_day_id,status);
-- One open objection per day: a second one would only queue the same complaint twice.
CREATE UNIQUE INDEX IF NOT EXISTS idx_attendance_objections_open_unique ON attendance_objections(attendance_day_id) WHERE status='open';

CREATE TABLE IF NOT EXISTS app_logs (
 id TEXT PRIMARY KEY,
 user_id TEXT REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 employee_id TEXT REFERENCES employees(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 level TEXT NOT NULL CHECK(level IN ('error','warning','info')),
 message TEXT NOT NULL CHECK(length(trim(message)) BETWEEN 1 AND 2000),
 stack TEXT CHECK(stack IS NULL OR length(stack)<=8000),
 context_json TEXT CHECK(context_json IS NULL OR (length(context_json)<=8000 AND json_valid(context_json))),
 app_version TEXT CHECK(app_version IS NULL OR length(app_version)<=40),
 device_fingerprint_hash TEXT,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_app_logs_created ON app_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_app_logs_level ON app_logs(level,created_at DESC);
