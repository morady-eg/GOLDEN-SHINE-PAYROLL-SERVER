-- The grace is the only tolerance: the first band starts at the first chargeable minute.
--
-- 0074 seeded the bands at 16..30 because the engine then subtracted a second grace inside the band
-- selection, so the bands were measured from twice the grace. That second subtraction is gone
-- (src/payroll-lateness.ts), and a band that starts at 16 would hide another 15 minutes of tolerance
-- that nobody could explain from the screen. The seed moves to 1..30.
--
-- Guarded: only the untouched seed is moved. If an operator has already edited the bands, nothing here
-- touches them, and the save route validates the shape the operator writes.
UPDATE lateness_bands SET from_minute=1, updated_at='2026-12-26T00:00:00.000Z'
WHERE id='b1' AND position=1 AND from_minute=16 AND to_minute=30 AND value_kind='fraction_day' AND value=25
  AND EXISTS(SELECT 1 FROM lateness_bands b2 WHERE b2.id='b2' AND b2.position=2 AND b2.from_minute=31 AND b2.to_minute=60 AND b2.value_kind='fraction_day' AND b2.value=50)
  AND EXISTS(SELECT 1 FROM lateness_bands b3 WHERE b3.id='b3' AND b3.position=3 AND b3.from_minute=61 AND b3.to_minute IS NULL AND b3.value_kind='fraction_day' AND b3.value=100);
