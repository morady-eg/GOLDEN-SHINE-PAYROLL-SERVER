# Changelog

One entry per slice, newest last. Each entry names the branch head, what changed, why, and the
migration it added (if any). Everything here was proven by running it: the full suite, the two
invariant scripts, and a build from an empty database.

## Group A — login and devices (`2ee885b`, `9102ffa`)

The first device of a user logs in directly; any other device waits for an ops decision. Forgot
password is a single-use code, valid two minutes, at most five a day. The password minimum is 8
characters (the user's own words), no complexity rule, and reusing the current password is refused.
No migration.

## Group B — attendance (`5898fa6`, migration `0064`)

Any employee can check in at any registered company site; GPS accuracy up to 100 m with 75 m of
tolerance on the site radius. The punch window is 15 minutes before the shift start to 3 hours
after. Grace is 15 minutes and ops alone edits it, for one site, a chosen group of sites, or all.

## Group C — manual attendance (`d8aa624`, migration `0065`)

Ops records attendance for several employees over a date range. Every row written is
`source='manual'` with the ops user recorded and the whole run audited.

## Group D — admin endpoints

- `72ee4b7` (migration `0066`): app releases (`/app/version`, `/app/version/report`, `/app/releases`,
  `PATCH /app/releases/{id}`), `GET /employees/{id}`, `GET /employees/{id}/salary-history`.
- `c48c3f7` (migration `0067`): notifications and `GET /admin/dashboard`.
- `42c4d8b`: the JSON reports (`/reports/attendance`, `/reports/payroll/{month}`,
  `/reports/employee/{id}`). Reports are read-only projections of stored rows and never recalculate
  money.
- `dc7b2e9`: the right-to-left text reordering in one tested place (`src/pdf-text.ts`).
- `77d69a6`: the report lines drawn one word at a time, right to left, after the library was proven
  to drop spaces at run boundaries.
- `8f0dbdd`: `GET /reports/attendance.pdf`, built from the same handler output as the JSON report.
- `6063701`: `GET /admin/locks` and `POST /admin/locks/unlock`. Only a lock whose lease has run out
  can be released.
- `5399ad6`: `GET /admin/attendance/grace`, the read path for the rule in force.
- `730f2d7`: `POST /attendance/{id}/edit`. A correction records who made it, when and the previous
  row; a reviewed day is frozen by migration `0054` and cannot be edited.

## Group D — correcting a reviewed day (`730f2d7`, migration `0068`)

`POST /attendance/{id}/edit` also corrects a day that was already reviewed, and only for
`ops_manager`: a supervisor may not re-decide a reviewed day, even his own. The month must still be
open and the employee must have no calculation, which is the line that protects payroll. The audit
records the previous reviewed state, who re-decided or un-reviewed the row, and whether the day was
sent back to review. Migration `0068` narrows the 0054 freeze to that money boundary: the identity
of the row never changes, and a month that is calculated or closed refuses the update exactly as
before.

## Group D — rest days cancel and restore (migration `0069`)

`POST /rest-days/{id}/cancel` and `POST /rest-days/{id}/restore` on an effective-dated weekly rest
row. A cancelled row is skipped by every reader that resolves the effective schedule, so cancelling
a rest day actually stops it counting in the payroll snapshot and the schedule in force before it
takes over; restoring puts the row back with its own effective date. Both are refused once the month
the row takes effect in has been calculated or closed. Migration `0069` adds the two cancellation
columns and narrows the 0024/0062 row freeze to allow this one update, with the money guard in the
database.

## Push notifications (migration `0070`)

`POST /push/register` and `POST /push/unregister` store one FCM token per device and replace it when
it rotates. `src/push.ts` sends through FCM HTTP v1 with the service account bound as the `FCM_SA`
Worker secret (project id read from it, never hardcoded), removes a token FCM rejects, and never
throws into the caller: `queuePush` hands the work to `waitUntil` and logs any failure.
`notifications.notify()` writes the feed row first and queues the push behind it, so the table stays
the record and the push stays a channel. The device decision is the first caller: the owner is told
on the phone bar when his device is approved, blocked or unblocked, and a failing push does not fail
the decision.

## The employee's own money (no migration)

`GET /me/payslip/{month}` and `GET /me/money` in `src/me.ts`. The payslip reads the month's stored
base salary, the day calculation, the earnings and deduction rows and, when it exists, the final-pay
snapshot, and returns finished money objects (`piasters`, `amount`, `currency: "EGP"`,
`unit: "piaster"`). A month that is not calculated says so instead of estimating; a month that is
calculated but not approved carries `approved: false` and `net_pay: null` so the app can label it.
The running summary reports what has been earned to date, what is pending, what is deducted and what
is withheld, all from the same tables. Only the caller's own employee row is ever read: another
employee's id answers `403`.

## Employee photos (migration `0071`)

`POST`, `GET` and `DELETE /me/photo` for the employee himself, and `POST /admin/employees/{id}/photo`
for ops. The bytes go to the `PHOTOS` KV namespace through `src/photo-storage.ts` (three calls:
put, get, delete); `employee_photos` holds the pointer, the content type, the size and the sha256,
one row per employee, replaced in place. The type is sniffed from the bytes rather than trusted from
the header, the cap is 2 MiB enforced while reading, and a missing photo answers `404 PHOTO_NOT_FOUND`
so the app can show a placeholder without treating it as a failure. Deleting removes both the object
and the row.

## Scheduled work (no migration)

`wrangler.toml` now carries a cron trigger (`*/15 * * * *`) and `src/index.ts` exports `scheduled()`,
which runs `runScheduled()` from `src/scheduled.ts`. Three jobs, each idempotent and each returning
what it changed: `auto_checkout` writes the automatic check-out seven hours after the check-in for a
day still open (the spec's one-punch rule), and `prune_password_reset_codes` and
`prune_rate_limits` remove rows a day past their window. One job failing is logged and does not stop
the others. No job changes a day's status or writes a money figure.

## Contract-end alerts and punch reminders (migrations `0072`, `0073`)

Two more jobs join `runScheduled()`, and neither one changes state or money: they write a
notification row and nothing else.

The contract belongs to the **site**, not the employee (new-server.md, Sites, Dec 21: a site may have
an optional contract with a start date and a duration in months, and the end date is computed;
sites-materials.md: "Contract date optional; contracts nearing end notify GM and ops at 30/20/10
days"). Migration `0073` adds `sites.contract_start_date`, `sites.contract_duration_months` and
`sites.contract_end_date` with a trigger that requires all three or none and refuses an end date
before the start; `POST` and `PATCH /admin/sites` accept the start date and the duration and compute
the end, clamping to the last day of a short month (31 January for one month ends 28 February).
`GET /admin/sites` returns all three fields. The first cut of this slice put `contract_end_date` on
`employees` (migration `0072`); `0073` drops that column, because there is no per-employee contract
in the spec and one concept is enough.

`contract_end_alerts` finds active sites whose contract ends in 30, 20 or 10 days (calculated on the
Cairo calendar day, not on UTC) and notifies the GM, the deputy and ops. The alert names the site
and its code, because the site is the client work it covers; there is no separate client table.

The new `scheduled_notifications` table (`job`, `dedupe_key`, `notification_id`, unique on the first
two) lets each job claim its work before it sends: the claim is an `INSERT … ON CONFLICT DO NOTHING`,
so a retried or overlapping cron run cannot send the same alert twice, and a second run at a later
hour of the same alert day sends nothing.

`punch_reminders` looks at every active employee with a shift assignment, works out whether the
shift has started in the site's own timezone, and reminds the employee's own login once per work
date if there is no attendance row for that day. The dedupe key is the employee and the work date,
so the fifteen-minute cadence sends one reminder per shift rather than a nag every quarter hour.

## The endpoint map, rebuilt from the code (no migration)

`docs/endpoints.md` is now generated from the router and the handlers rather than from a hand-kept
list: for each of the 106 routes it carries who may call it, the body and query fields the handler
reads, and every error code the handler and its helpers can answer. `tests/endpoints-doc.test.mjs`
regenerates the page and fails when it differs from the file, so the map cannot drift again. The
prose a table cannot carry (the two router gates, and codes that look alike but are not) moved to
`docs/endpoints.notes.md`.

The sweep found four things the old page had wrong:
- `GET`, `POST` and `DELETE /me/photo` were missing entirely: the router matches them with an array
  of methods, which the old generator did not read.
- `GET /leave/team` was missing for the same reason, a line that answers two paths.
- `GET /admin/users`, `POST /admin/users`, `POST /admin/users/update`, `/admin/users/permissions`,
  `/admin/permissions/*`, `/admin/devices*` and `/admin/general-supervisor-assignments` were listed
  as "any signed-in session" or "see handler". The router refuses everyone but `ops_manager` at
  `src/index.ts:145` before those handlers run.
- `GET /reports/attendance` was listed as `attendance.read` alone. The guard is `attendance.read`
  **or** the `gm`/`deputy_accounts` role, and the page now says so.
