-- Contract end dates, and the ledger that makes a scheduled notification fire once.
--
-- The date is the day the contract ends; the alerts at 30, 20 and 10 days are notifications only
-- and never touch pay or an employee's status.

ALTER TABLE employees ADD COLUMN contract_end_date TEXT;

CREATE TRIGGER IF NOT EXISTS trg_employees_contract_end_format
BEFORE UPDATE OF contract_end_date ON employees
WHEN NEW.contract_end_date IS NOT NULL
 AND (length(NEW.contract_end_date)<>10 OR date(NEW.contract_end_date) IS NULL OR strftime('%Y-%m-%d',julianday(NEW.contract_end_date))<>NEW.contract_end_date)
BEGIN SELECT RAISE(ABORT,'CONTRACT_END_DATE_INVALID'); END;

-- One row per notification a job has already produced, so a re-run of the cron cannot send the
-- same warning twice. The key is what makes it the same warning: employee, date and which alert.
CREATE TABLE IF NOT EXISTS scheduled_notifications (
  id TEXT PRIMARY KEY,
  job TEXT NOT NULL,
  dedupe_key TEXT NOT NULL,
  notification_id TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(job,dedupe_key)
);
