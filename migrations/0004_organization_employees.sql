-- Organization and employee directory. Apply after 0003.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS sites (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS employees (
  id TEXT PRIMARY KEY,
  employee_code TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  site_id TEXT NOT NULL REFERENCES sites(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  supervisor_employee_id TEXT REFERENCES employees(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  employment_status TEXT NOT NULL DEFAULT 'active'
    CHECK (employment_status IN ('active','suspended','terminated')),
  hired_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (supervisor_employee_id IS NULL OR supervisor_employee_id <> id)
);

CREATE INDEX IF NOT EXISTS idx_employees_supervisor_status
  ON employees(supervisor_employee_id, employment_status, employee_code);
CREATE INDEX IF NOT EXISTS idx_employees_site_status
  ON employees(site_id, employment_status, employee_code);
CREATE INDEX IF NOT EXISTS idx_employees_job
  ON employees(job_id);

-- users.employee_id predates the employee table, so enforce its relationship
-- with triggers rather than rebuilding the identity table and risking its data.
CREATE TRIGGER IF NOT EXISTS trg_users_employee_link_insert
BEFORE INSERT ON users
WHEN NEW.employee_id IS NOT NULL
 AND NOT EXISTS (SELECT 1 FROM employees WHERE id = NEW.employee_id)
BEGIN
  SELECT RAISE(ABORT, 'EMPLOYEE_LINK_NOT_FOUND');
END;

CREATE TRIGGER IF NOT EXISTS trg_users_employee_link_update
BEFORE UPDATE OF employee_id ON users
WHEN NEW.employee_id IS NOT NULL
 AND NOT EXISTS (SELECT 1 FROM employees WHERE id = NEW.employee_id)
BEGIN
  SELECT RAISE(ABORT, 'EMPLOYEE_LINK_NOT_FOUND');
END;

CREATE TRIGGER IF NOT EXISTS trg_employee_link_delete
BEFORE DELETE ON employees
WHEN EXISTS (SELECT 1 FROM users WHERE employee_id = OLD.id)
BEGIN
  SELECT RAISE(ABORT, 'EMPLOYEE_HAS_LOGIN');
END;
