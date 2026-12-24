-- Weekly-rest requests are durable workflow/audit records.
-- Only the one-way Ops decision may update a pending request; identity and
-- scheduling fields are immutable from creation, and decided rows are frozen.

CREATE TRIGGER IF NOT EXISTS trg_weekly_rest_identity_immutable
BEFORE UPDATE ON weekly_rest_requests
WHEN NEW.id IS NOT OLD.id
 OR NEW.employee_id IS NOT OLD.employee_id
 OR NEW.rest_date IS NOT OLD.rest_date
 OR NEW.week_start IS NOT OLD.week_start
 OR NEW.requested_by_user_id IS NOT OLD.requested_by_user_id
 OR NEW.requested_by_role IS NOT OLD.requested_by_role
 OR NEW.created_at IS NOT OLD.created_at
BEGIN SELECT RAISE(ABORT,'WEEKLY_REST_REQUEST_IDENTITY_IMMUTABLE'); END;

CREATE TRIGGER IF NOT EXISTS trg_weekly_rest_decided_no_update
BEFORE UPDATE ON weekly_rest_requests
WHEN OLD.status<>'pending_ops'
BEGIN SELECT RAISE(ABORT,'WEEKLY_REST_REQUEST_IMMUTABLE'); END;

CREATE TRIGGER IF NOT EXISTS trg_weekly_rest_request_no_delete
BEFORE DELETE ON weekly_rest_requests
BEGIN SELECT RAISE(ABORT,'WEEKLY_REST_REQUEST_IMMUTABLE'); END;

-- An approved extra-shift request is the source of a permanent payroll earning.
-- Deleting even a rejected/pending request would erase workflow evidence and can
-- release the active-request deduplication key for a previously paid application.
CREATE TRIGGER IF NOT EXISTS trg_extra_shift_request_no_delete
BEFORE DELETE ON extra_shift_requests
BEGIN SELECT RAISE(ABORT,'EXTRA_SHIFT_REQUEST_IMMUTABLE'); END;
