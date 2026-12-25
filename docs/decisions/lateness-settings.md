# Lateness is a switch, not a constant

**Decision (user, 25 Dec 2026).** Lateness deduction stays **off**, exactly as production has it
today, and it is turned on from the admin app: "هنفعلها من الادمن". One master switch above the
bands, so the whole thing closes at once.

**What was built.** `lateness_settings` (one row: `enabled`, `grace_minutes`, who and when) and
`lateness_bands` (three rows: 16–30 = 25% of a day, 31–60 = 50%, 61+ = 100%, all disabled), seeded by
`migrations/0074`. `GET /admin/attendance/lateness` reads them (`attendance.read`), `POST` replaces
the document (`ops_manager` + `attendance.edit`, the same guard as the per-site grace route), with
`expected_updated_at` for concurrency, a required `reason`, and an `audit_events` row carrying the
whole before and after. The payroll engine reads the same tables through `loadLatenessPolicy`
(`src/payroll.ts:262`), so "off" means a deduction of exactly zero, not a constant in code.

**Why the switch has to reach the engine.** Before this slice the engine charged every chargeable
minute at `salary/30/480` unconditionally (`src/payroll-lateness-money.ts`). A settings screen over
that engine would have been a lie: the screen would say off while the money came off. The engine
change is the point of the slice, and it is limited to reading the policy; nothing else in the
payroll arithmetic moved.

**Rejected alternatives.**
- *Turn production's bands on as part of the move.* The user chose "off" and admin control. Moving
  staff while switching deduction on would take money from people where production takes none.
- *Keep per-minute charging and make the bands cosmetic.* That would misdescribe what the engine
  does, and the admin app would show a number the payroll ignores.
- *No master switch, only per-band switches.* The user asked to close the whole thing from one place,
  not band by band.
- *Store the grace as a band (0–15) as production does.* The grace is a window, not a band: making it
  a row invites two sources of truth with `attendance_grace_settings`, which already carries per-site
  overrides.
- *A new permission key (`attendance.rules`).* Reusing `attendance.edit` with the ops-only role keeps
  the catalogue at 45 keys and matches the guard the grace route already uses.

**What happens to old data.** Enabling takes effect from the next calculation. A month already
calculated or closed is not re-opened and no stored reservation changes.
