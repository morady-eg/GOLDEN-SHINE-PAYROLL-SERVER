-- The creator-role snapshot is financial evidence used by the employee expense cap.
-- UPDATE/DELETE guards alone do not stop SQLite INSERT OR REPLACE from swapping it.
CREATE TRIGGER IF NOT EXISTS trg_expense_request_origin_role_no_reinsert
BEFORE INSERT ON expense_request_origin_roles
WHEN EXISTS(
 SELECT 1 FROM expense_request_origin_roles r
 WHERE r.expense_request_id=NEW.expense_request_id
)
BEGIN SELECT RAISE(ABORT,'EXPENSE_ORIGIN_ROLE_IMMUTABLE'); END;
