-- An extra-shift request is the durable source of a payroll earning.
-- Preserve workflow evidence and the active-request deduplication key permanently.
CREATE TRIGGER IF NOT EXISTS trg_extra_shift_request_no_delete
BEFORE DELETE ON extra_shift_requests
BEGIN SELECT RAISE(ABORT,'EXTRA_SHIFT_REQUEST_IMMUTABLE'); END;
