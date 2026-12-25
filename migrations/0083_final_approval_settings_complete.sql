-- Every final-approval kind needs a row, or its key opens a switch that cannot be flipped:
-- POST /admin/final-approvals used to UPDATE only, so a kind without a row answered 404 and the
-- feature stayed closed no matter what the permission said.
--
-- This seeds every kind the schema allows, all closed, and is idempotent so a database that already
-- has some rows only gains the missing ones. The handler is an upsert now, so this is a repair for
-- existing databases, not the mechanism.
INSERT OR IGNORE INTO final_approval_settings(kind,enabled,updated_by_user_id,updated_at) VALUES
 ('expenses',0,NULL,'2026-12-25T00:00:00.000Z'),
 ('leave',0,NULL,'2026-12-25T00:00:00.000Z'),
 ('attendance',0,NULL,'2026-12-25T00:00:00.000Z'),
 ('extra_shifts',0,NULL,'2026-12-25T00:00:00.000Z'),
 ('worktime',0,NULL,'2026-12-25T00:00:00.000Z'),
 ('site_move',0,NULL,'2026-12-25T00:00:00.000Z');
