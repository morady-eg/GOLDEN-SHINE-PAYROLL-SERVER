-- The supervisor decides leave in the old server (`decide_leave`), and the new ceiling did not carry it.
-- The route guard is `leave.decide` (src/weekly-rest.ts:69), so the ceiling has to hold it or the
-- supervisor loses a capability at cutover. The view reads permission_ceilings, so one row is enough.
INSERT OR IGNORE INTO permission_ceilings(role,permission_key) VALUES('general_supervisor','leave.decide');
