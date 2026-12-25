-- Lateness is a switch, not a constant.
--
-- The user's decision (25 Dec): lateness deduction stays OFF, exactly as production has it today,
-- and it is turned on from the admin app. There is one master switch above the bands, so the whole
-- thing closes at once; the three bands are the old production values (25/50/100 of a day) and they
-- are seeded disabled with the master switch off, so a cutover deducts nothing new.

CREATE TABLE IF NOT EXISTS lateness_settings (
  id TEXT PRIMARY KEY CHECK (id='default'),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0,1)),
  grace_minutes INTEGER NOT NULL CHECK (grace_minutes BETWEEN 0 AND 240),
  updated_by_user_id TEXT REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  updated_at TEXT NOT NULL
);

-- value_kind: `none` charges nothing, `fraction_day` charges a percentage of one day's wage,
-- `minutes` charges the chargeable minutes at the per-minute rate (salary/30/480), `piasters` is a
-- flat amount. `minutes` keeps value at 0: the charge is the actual minutes, not a constant.
-- The 0..grace range is not a band: the grace covers it.
CREATE TABLE IF NOT EXISTS lateness_bands (
  id TEXT PRIMARY KEY,
  position INTEGER NOT NULL,
  from_minute INTEGER NOT NULL CHECK (from_minute >= 1),
  to_minute INTEGER,
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0,1)),
  value_kind TEXT NOT NULL CHECK (value_kind IN ('none','fraction_day','minutes','piasters')),
  value INTEGER NOT NULL DEFAULT 0 CHECK (value >= 0),
  updated_at TEXT NOT NULL,
  CHECK (to_minute IS NULL OR to_minute >= from_minute),
  CHECK (value_kind <> 'fraction_day' OR value BETWEEN 0 AND 100),
  CHECK (value_kind <> 'minutes' OR value = 0),
  CHECK (value_kind <> 'piasters' OR value BETWEEN 0 AND 1000000),
  CHECK (value_kind <> 'none' OR value = 0)
);

INSERT OR IGNORE INTO lateness_settings(id,enabled,grace_minutes,updated_by_user_id,updated_at)
VALUES('default',0,15,NULL,'2026-12-25T00:00:00.000Z');

INSERT OR IGNORE INTO lateness_bands(id,position,from_minute,to_minute,enabled,value_kind,value,updated_at) VALUES
 ('b1',1,16,30,0,'fraction_day',25,'2026-12-25T00:00:00.000Z'),
 ('b2',2,31,60,0,'fraction_day',50,'2026-12-25T00:00:00.000Z'),
 ('b3',3,61,NULL,0,'fraction_day',100,'2026-12-25T00:00:00.000Z');
