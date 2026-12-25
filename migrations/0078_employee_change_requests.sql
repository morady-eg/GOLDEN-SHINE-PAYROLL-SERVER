-- Two changes a general supervisor can ask for and ops decides: an employee's work time (his shift)
-- and his site. The spec lists both as "GS changes it with ops approval", and the final-approval keys
-- let ops hand that decision to a named supervisor per kind.
--
-- There was no request flow at all before this: a supervisor had nothing to ask with, so a final
-- approval key for it would have been a key with no route behind it.

CREATE TABLE IF NOT EXISTS employee_change_requests (
  id TEXT PRIMARY KEY,
  employee_id TEXT NOT NULL REFERENCES employees(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  kind TEXT NOT NULL CHECK (kind IN ('worktime','site_move')),
  effective_from TEXT NOT NULL,
  to_shift_id TEXT REFERENCES shifts(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  to_site_id TEXT REFERENCES sites(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  reason TEXT NOT NULL,
  requested_by_user_id TEXT NOT NULL REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'pending_ops' CHECK (status IN ('pending_ops','approved','rejected')),
  decided_by_user_id TEXT REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  decided_at TEXT,
  decision_reason TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK ((kind='worktime' AND to_shift_id IS NOT NULL AND to_site_id IS NULL)
      OR (kind='site_move' AND to_site_id IS NOT NULL AND to_shift_id IS NULL))
);

CREATE INDEX IF NOT EXISTS idx_employee_change_requests_status
  ON employee_change_requests(status, employee_id);

-- One switch per request kind. A final-approval key only works while its switch is on, so ops can
-- close the bypass again without touching anybody's permissions.
CREATE TABLE IF NOT EXISTS final_approval_settings (
  kind TEXT PRIMARY KEY CHECK (kind IN ('expenses','leave','attendance','extra_shifts','worktime','site_move')),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0,1)),
  updated_by_user_id TEXT REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  updated_at TEXT NOT NULL
);

INSERT OR IGNORE INTO final_approval_settings(kind,enabled,updated_by_user_id,updated_at) VALUES
 ('worktime',0,NULL,'2026-12-25T00:00:00.000Z'),
 ('site_move',0,NULL,'2026-12-25T00:00:00.000Z'),
 ('leave',0,NULL,'2026-12-25T00:00:00.000Z'),
 ('attendance',0,NULL,'2026-12-25T00:00:00.000Z'),
 ('extra_shifts',0,NULL,'2026-12-25T00:00:00.000Z');
