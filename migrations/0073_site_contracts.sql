-- The contract belongs to the site, not the employee.
--
-- new-server.md, Sites (Dec 21): "A site may have an optional contract: start date and duration in
-- months (any number); end date computed automatically." sites-materials.md says the same: the
-- contract date is a property of the site and the alert is about the site's contract running out.
-- There is no per-employee contract in the spec, so the column 0072 put on `employees` goes and the
-- concept lives on `sites` only.

DROP TRIGGER IF EXISTS trg_employees_contract_end_format;
ALTER TABLE employees DROP COLUMN contract_end_date;

ALTER TABLE sites ADD COLUMN contract_start_date TEXT;
ALTER TABLE sites ADD COLUMN contract_duration_months INTEGER
  CHECK (contract_duration_months IS NULL OR contract_duration_months BETWEEN 1 AND 600);
ALTER TABLE sites ADD COLUMN contract_end_date TEXT;

-- A contract is all three fields or none of them: a start date with no duration has no end date,
-- and an end date with no start is not a contract. Formats and order are checked here; the
-- arithmetic is the application's (month-end clamping is a rule, not a date function default).
CREATE TRIGGER IF NOT EXISTS trg_sites_contract_insert
BEFORE INSERT ON sites
WHEN (NEW.contract_start_date IS NULL)<>(NEW.contract_duration_months IS NULL)
 OR (NEW.contract_start_date IS NULL)<>(NEW.contract_end_date IS NULL)
 OR (NEW.contract_start_date IS NOT NULL AND (
  length(NEW.contract_start_date)<>10 OR date(NEW.contract_start_date) IS NULL
  OR strftime('%Y-%m-%d',julianday(NEW.contract_start_date))<>NEW.contract_start_date
  OR length(NEW.contract_end_date)<>10 OR date(NEW.contract_end_date) IS NULL
  OR strftime('%Y-%m-%d',julianday(NEW.contract_end_date))<>NEW.contract_end_date
  OR NEW.contract_end_date<NEW.contract_start_date))
BEGIN SELECT RAISE(ABORT,'SITE_CONTRACT_INVALID'); END;

CREATE TRIGGER IF NOT EXISTS trg_sites_contract_update
BEFORE UPDATE OF contract_start_date,contract_duration_months,contract_end_date ON sites
WHEN (NEW.contract_start_date IS NULL)<>(NEW.contract_duration_months IS NULL)
 OR (NEW.contract_start_date IS NULL)<>(NEW.contract_end_date IS NULL)
 OR (NEW.contract_start_date IS NOT NULL AND (
  length(NEW.contract_start_date)<>10 OR date(NEW.contract_start_date) IS NULL
  OR strftime('%Y-%m-%d',julianday(NEW.contract_start_date))<>NEW.contract_start_date
  OR length(NEW.contract_end_date)<>10 OR date(NEW.contract_end_date) IS NULL
  OR strftime('%Y-%m-%d',julianday(NEW.contract_end_date))<>NEW.contract_end_date
  OR NEW.contract_end_date<NEW.contract_start_date))
BEGIN SELECT RAISE(ABORT,'SITE_CONTRACT_INVALID'); END;
