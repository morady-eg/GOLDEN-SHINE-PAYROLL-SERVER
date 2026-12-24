-- Protect partial-unique workflow identities from REPLACE with a new row ID.
DROP TRIGGER IF EXISTS trg_weekly_rest_request_no_reinsert;
CREATE TRIGGER trg_weekly_rest_request_no_reinsert
BEFORE INSERT ON weekly_rest_requests
WHEN EXISTS(
 SELECT 1 FROM weekly_rest_requests r
 WHERE r.id=NEW.id
    OR (
      r.employee_id=NEW.employee_id
      AND r.week_start=NEW.week_start
      AND r.status IN ('pending_ops','approved')
      AND NEW.status IN ('pending_ops','approved')
    )
)
BEGIN SELECT RAISE(ABORT,'WEEKLY_REST_REQUEST_IMMUTABLE'); END;

DROP TRIGGER IF EXISTS trg_extra_shift_request_no_reinsert;
CREATE TRIGGER trg_extra_shift_request_no_reinsert
BEFORE INSERT ON extra_shift_requests
WHEN EXISTS(
 SELECT 1 FROM extra_shift_requests r
 WHERE r.id=NEW.id
    OR r.request_id=NEW.request_id
    OR (
      r.employee_id=NEW.employee_id
      AND r.catalog_id=NEW.catalog_id
      AND r.application_date=NEW.application_date
      AND r.status IN ('pending_gs','pending_ops','approved')
      AND NEW.status IN ('pending_gs','pending_ops','approved')
    )
)
BEGIN SELECT RAISE(ABORT,'EXTRA_SHIFT_REQUEST_IMMUTABLE'); END;

DROP TRIGGER IF EXISTS trg_penalty_request_no_reinsert;
CREATE TRIGGER trg_penalty_request_no_reinsert
BEFORE INSERT ON penalty_requests
WHEN EXISTS(
 SELECT 1 FROM penalty_requests p
 WHERE p.id=NEW.id OR p.request_id=NEW.request_id
)
BEGIN SELECT RAISE(ABORT,'PENALTY_SOURCE_IMMUTABLE'); END;
