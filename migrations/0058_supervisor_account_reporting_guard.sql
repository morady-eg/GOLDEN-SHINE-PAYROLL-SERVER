-- A reporting-line supervisor cannot lose the active GS account while active employees still depend on that reporting line.
-- This protects supervisor assignment integrity when a user role or account status changes.

PRAGMA foreign_keys = ON;

DROP TRIGGER IF EXISTS trg_general_supervisor_account_guard;
CREATE TRIGGER trg_general_supervisor_account_guard
BEFORE UPDATE OF role,is_active,employee_id ON users
WHEN OLD.role='general_supervisor'
 AND OLD.is_active=1
 AND (
   NEW.role<>'general_supervisor'
   OR NEW.is_active<>1
   OR NEW.employee_id IS NOT OLD.employee_id
 )
 AND EXISTS (
   SELECT 1 FROM employees report
   WHERE report.supervisor_employee_id=OLD.employee_id
     AND report.employment_status='active'
 )
BEGIN SELECT RAISE(ABORT,'SUPERVISOR_HAS_ACTIVE_REPORTS'); END;
