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

## The production migration rehearsal, mapped (no migration, no code)

`docs/migration-rehearsal.md` now carries the table-by-table mapping written against the operator's
read-only dump of production, with column names taken from it. Three findings shape it: production is
an earlier generation of the schema (`attendance` with one `checked_at`, `expenses` with a `work_date`,
`payroll_months` with `payroll_statements`), not a rename; there is no payroll history to move because
no statement has ever been computed (one November month, closed and reopened three seconds later,
zero statements); and the money that exists is countable (500,000 piasters approved, 450,000 pending,
50,000 cancelled; 301 accepted and 3 in-review attendance rows).

The sharp edges the mapping names: `attendance`'s single timestamp has to become a clock-in with a
clock-out the import writes itself, or the automatic check-out job would stamp seven-hour check-outs
onto 304 historical rows; the six `attendance_rules` rows are money rules this server hardcodes, so
they must be read against the engine and confirmed equal before anything moves; `permission_keys`'
57 rows have no table here because permissions are code-level keys; and one deleted employee's
snapshot has no home.

## Production rules against this server's rules (no code, no engine change)

`docs/migration-rules-diff.md` compares the production rows the operator pulled with the code here:
the six `attendance_rules`, the twenty-row penalty catalogue and its values, all 57 permission keys,
the ten shifts and 25 site-to-shift rows, and the empty `employee_rule_overrides`.

The finding that matters is a switch, not a value: all four lateness bands in production are disabled
and only the 15-minute grace is on, so production deducts nothing for lateness, while this server
charges `salary/30/480` per minute past the grace. The two models are also different arithmetic
(banded fractions of a day against per-minute pay), so enabling the bands would not reproduce this
server's numbers either. The engine was not touched; the decision is the user's.

Also recorded: the penalty catalogue's `value_hundredths` is hundredths of a day, not piasters, so it
imports by name and not by money; 27 of the 57 permission keys name behaviours this server does not
have, and each is listed with what it did; the ten shifts translate without changing anyone's hours,
while one test shift and the site-to-shift list are decisions; and per-employee rule overrides have
nowhere to go here whether or not the table is empty.

## Lateness is a switch (migration `0074`)

`lateness_settings` (master `enabled`, `grace_minutes`) and `lateness_bands` (three bands, the old
production values 25/50/100 of a day, seeded disabled) with two routes: `GET /admin/attendance/lateness`
(`attendance.read`) and `POST /admin/attendance/lateness` (`ops_manager` + `attendance.edit`, same guard
as the per-site grace route) with `expected_updated_at`, a required `reason` and an `audit_events` row
carrying the whole before and after. The payroll engine reads the policy once per calculation run
(`src/payroll.ts:262`) and charges exactly zero when the master switch is off. Four value kinds:
`none`, `fraction_day` (percent of one day's wage), `minutes` (the chargeable minutes at
`salary/30/480`, which is the old behaviour), `piasters` (flat). Tests: 7 unit cases in
`tests/lateness-bands.test.mjs` (off = zero on a 5,000 EGP salary, one case per value kind, the grace
before the band, the band table's shape) and 6 integration cases in
`tests/lateness-settings.integration.test.mjs` (seeded defaults, audit row, stale write refused,
invalid document refused, supervisor may read but not write). Decision and rejected alternatives:
`docs/decisions/lateness-settings.md`.

## مراجعة السيرفر — الجزء الأول (هيكل المشروع وبوابة الدخول والـ API)

`docs/review/01-structure-and-api.md`: هيكل المشروع وكل ملف بيعمل إيه، بوابة الدخول خطوة بخطوة
بأرقام أسطر (`src/index.ts:35` … `:166`)، شكل الرد والخطأ، وما هو متحجر في الكود في هذا الجزء ويصلح
يبقى إعداد (مدة الجلسة، الخمول، حدود المحاولات، طول كلمة السر، صلاحية كود الاسترجاع، حد حجم الطلب،
CORS). المشاكل المذكورة: مفيش إصدار للـ API، الجلسة بتتمدد من غير سقف (`src/identity.ts:85`)، بوابة
مدير التشغيل في نص جدول المسارات (`src/index.ts:145`) بتخلي أي مسار جديد يقع على الجهة الغلط، وحدود
حجم الطلب مختلفة من ملف لملف.

## Part one, closed: session ceiling, no inherited guards, one API contract

- Session: 30 days from creation as a hard ceiling (`src/identity.ts:22`), 7 idle days, and the
  sliding timestamp is refreshed at most once an hour instead of on every request (`:94-95`), which
  removes a D1 write per call.
- The `ops_manager` gate is out of the middle of the route table: every ops route carries `opsOnly`
  on its own line (`src/index.ts:35`), so a new route cannot inherit a permission from where it sits.
- `src/api.ts` is the API's contract in one place: `API_VERSION`, `MAX_BODY_BYTES` (64 KB, enforced
  before any handler runs with `413 REQUEST_TOO_LARGE`), `REQUEST_TIMEOUT_MS` (25 s, then
  `504 REQUEST_TIMEOUT`), the `/v1` prefix (accepted and stripped), `x-request-id` and
  `x-api-version` on every response, and `request_id` in every refusal body.
- CORS is closed by default: no configuration means no CORS headers (`src/cors.ts:5-6`).
- Tests: `tests/session-policy.test.mjs` (3), `tests/api-contract.test.mjs` (5),
  `tests/admin-routes-guarded.test.mjs` (2, which caught `GET /finance/audit` reading as open because
  the generator only understood `json(...)` guards, not `reply(...)` — both fixed).

## Part two reviewed, and one error rule for the whole API

`docs/review/02-identity.md`: login by mobile or username, the device fingerprint and the first-device
rule, the session's checks, changing a password, self-service reset (mobile + national ID answers with
a code on screen, two minutes, five a day), the device decisions, and the answer to "what does an
employee who forgets his password do" — he can reset himself, but only if his national ID is on file,
and there is no admin route to reset one.

`docs/api-errors.md` is the one rule for error codes, generated from the code: 196 codes, each with a
single HTTP status, grouped by 400/401/403/404/409/413/415/429/500/503/504. Three codes used to answer
with two statuses; two of them were split by introducing `EMPLOYEE_NOT_ACTIVE` (409) and
`INVALID_PUNCH_TIMES` (400) beside the shipped codes, and `SUPERVISOR_IDENTITY_REQUIRED` was corrected
to 403. No shipped code was renamed. `tests/api-errors-table.test.mjs` fails when a code appears that
is not in the table, or when one code returns two statuses.

## Part two, closed: the code never leaves the server, ops can always reset, and no one can lock an account

- `POST /auth/password-reset/request` no longer returns the code. The code goes to the user's own
  notifications and devices (`notify`, kind `auth.password_reset_code`), and the response is the same
  sentence for a real pair, an unknown pair, an inactive employee and an account that has used its
  five codes — so it cannot be used to test who exists. The IP limit (30 per 15 minutes) stays.
- `POST /admin/users/password-reset` is new: `ops_manager` + `users.manage`, a temporary 12-character
  password returned once, `must_change_password=1`, every session revoked, and an `audit_events` row
  that carries the reason and never the password.
- Login no longer locks an account. The per-account cap (8 in 15 minutes, which let anyone shut an
  employee out by failing on his name) is gone; a wrong password now waits 1, 2, 4 seconds and every
  attempt is written to `audit_events` as `auth.login_failed` with a hashed identifier. The IP limit
  stays as flood protection, and the request timeout is 25 s so the delay cannot outlive it.
- `RESET_NOT_AVAILABLE` answers 403 instead of 400, because it is a permission-shaped refusal.
- One body limit everywhere: the 18 files that each carried `8192` now read `MAX_BODY_BYTES` from
  `src/api.ts`, so the gate and the parsers agree on 64 KB.
- `docs/review/03-roles-and-permissions.md`: the five roles, the 45 keys, each role's ceiling, the
  per-user override, and the finding that overrides only ever remove: a `grant` row is stored, shown
  in the admin screen, and changes nothing.

## Part four — the single-user override gives a permission (migration `0075`)

The override table could only take a permission away: a `grant` above the role ceiling was refused by
the API and ignored by `effectivePermissions`, so an admin could see a "granted" row that changed
nothing. A grant now adds the key, a revoke removes one (or takes back a grant), and seven keys stay
reserved to ops — the money chain (`payroll.close`, `payroll.approve`, `payroll.adjust`) plus
`users.manage`, `permissions.manage`, `employees.manage`, `expenses.admin`. Migration `0075` rewrites
the 0044 database guards, which refused every grant at the row level, and keeps every old condition
(active ops, never self, active target, no revoked `permissions.manage`); the audit triggers are
untouched, so each grant and revoke still records its reason and before/after. Two new codes:
`PERMISSION_NOT_GRANTABLE` (403) and `PERMISSION_ALREADY_GRANTED` (409). Decision and rejected
alternatives in `docs/decisions/permission-grants.md`; the review of employees, sites, jobs and
supervision, with the 45-against-57 permission-key comparison and the six final-approval keys, is
`docs/review/04-employees-sites-jobs.md`.

## Part five — the guards around employees (migration `0076`)

- A general supervisor now opens only the files of the employees assigned to him; the single-file
  route applies the same scope the list route always did (`src/organization.ts`).
- Salary history is a permission, not a role: `employees.salary.read`, reserved to ops (it can never
  be granted), and an employee always sees his own.
- The final delete exists and is ops-only: `employees.delete`, a written reason, an audit row holding
  the whole row before it goes, and a refusal when a login, payroll, salary history or the deduction
  ledger still points at the employee. Nothing is deleted automatically; terminating a contract is
  still the normal exit.
- `employees.supervisor_employee_id` is retired: the three database guards on it could never fire and
  the cycle check under it could never run, because the API refused to write the column at all. The
  pointer now aborts on any write, and the demotion guard reads `general_supervisor_assignments`
  instead of the retired column. Decision and rejected alternatives: `docs/decisions/retire-supervisor-pointer.md`.
- Five permission keys that no route checked are gone from the catalog (`money.read`, `reports.read`,
  `attachments.read`, `notifications.manage`) and `self.view` now guards the employee's own money
  routes, so no row on the permissions screen promises something the server does not enforce.
- The supervisor-assignment audit no longer invents a before-state for a row that did not exist.

## Part five — the permission is the whole test (migration `0077`)

- The role half of every permission guard is gone (35 handlers in 18 files). A granted key now opens
  every route it guards: `GET /employees` and `GET /reports/attendance` included, which had kept
  answering 403 to a caller whose permission was live. The role-list escapes around `payroll.read`,
  `audit.read`, `penalties.read`, `attendance.read` and `payroll.approve` are gone too.
- Anything that must stay with ops is now a reserved key, not a role check: `payroll.approve` for the
  final pay snapshot, `attendance.rules` (new) for the lateness switch, `app.releases` (new) for the
  app release routes, and `attendance.edit` for manual attendance — that last one is grantable, which
  is what the spec means by "ops only (or GS with approval)".
- Migration `0077` replaces the 0065 trigger that demanded the ops role to record manual attendance;
  the recorder must now hold `attendance.edit` (the ops role, the general supervisor role, or a live
  grant of the key). A supervisor holding the key was refused by the database after the handler had
  said yes.
- `docs/permissions-map.md` is generated from the code: every key, every handler that checks it, and
  whether it can be granted. `tests/permission-map.test.mjs` fails when a key guards nothing or a
  handler checks the role next to the key; `tests/permission-table.integration.test.mjs` walks the
  whole catalog (grant -> live -> revoke -> gone) and seven read routes (closed -> open -> closed).
- Two role comparisons remain next to a permission check and both are behaviour, not guards: an
  employee requesting for himself, and the branch that picks which key applies.

## Part five — change requests, the final-approval switch, and the report's own view (migration `0078`)

- The two changes a general supervisor asks for now have a flow: `POST /admin/employee-changes`
  (work time or site, with a reason and an effective date), `POST /admin/employee-changes/decide`,
  and `GET /admin/employee-changes` scoped to his assigned employees. Approving applies the change:
  a site move rewrites `employees.site_id`, a work-time change closes the open shift assignment and
  opens the new one with the shift snapshot captured at assignment time. Both are audited.
- The final-approval bypass for those two kinds: `final.worktime` and `final.site_move` (grantable,
  which is the point) plus one switch per kind in `final_approval_settings`. The switch is what ops
  opens and closes with the reserved `permissions.manage`; a key alone does nothing while its switch
  is off. `attendance.review.override` and `audit.identity.read` are the two reserved keys from the
  review (re-deciding a reviewed day, and seeing names in the audit trail).
- `GET /reports/attendance` without `employee_id` is no longer a refusal: a granted employee reads
  his own record, a supervisor reads his team, ops, the GM and the deputy read everything, and a
  caller who is none of those gets `EMPLOYEE_ID_REQUIRED` (400) instead of `FORBIDDEN`.
- The permission map now shows 49 keys, every one guarded, and the endpoints table describes the
  conditional guard on the decide route honestly.

## Part five — the leave bypass (migration `0079`)

`final.leave` (grantable) plus the leave switch lets a general supervisor decide his own employee's
weekly-rest request instead of handing it to ops. Migration `0079` relaxes the 0009 trigger that
demanded an ops decider: the decider is ops, or a user holding `final.leave` while the leave switch is
open. The supervisor is still scoped to his assigned employees, and a self-approval is still refused.

The other three kinds (`final.expenses`, `final.attendance`, `final.extra_shifts`) are not in the
catalog yet on purpose: each of their flows has its own database trigger to audit first, and a key in
the catalog that a trigger refuses is exactly the false promise this review keeps removing.

## Part five — the attendance bypass, and signing in with a mobile-shaped username (migration `0080`)

- A punch under review is now reviewed by the supervisor and decided by ops: without `final.attendance`
  his accept leaves the day `pending_review` with `review_stage='supervisor_reviewed'`, so payroll
  counts it as nothing (not paid, not deducted, not absent) until ops decides. With the key and the
  attendance switch open, his review is the decision. Migration `0080` adds the stage column and lets
  the review metadata trigger accept a supervisor's review; the status vocabulary could not grow a new
  value without rebuilding `attendance_days`, which would drop every trigger on it.
- `docs/role-triggers.md` is generated from the migrations: every database trigger that still decides
  by role (62 of them), so the worklist is visible instead of remembered.
- Login tries both identifier routes in a fixed order — the username first, then the employee's mobile.
  An account whose username is itself a mobile number (the live ops account, `01027455149`) used to be
  sent down the mobile lookup only, so its password was checked against a different employee row and
  never matched. Either route alone now signs in, and the refusal stays the same single answer.

## Part five — the extra-shift bypass, and what the transition guard actually refuses (migration `0081`)

The suspicion that `trg_extra_shift_request_transition_guard` (0041) refused the ordinary
`pending_gs -> pending_ops` hand-off was wrong, and the proof is in the new test: that transition works.
The failures came from my own fixture — a missing weekly-rest schedule row first, then a reset that
tried to move a decided request back to `pending_gs`, which the guards refuse on purpose (a decided
request is neither revertible nor deletable).

With that settled, migration `0081` adds one transition and nothing else: with `final.extra_shifts` and
the extra_shifts switch open, the supervisor's confirm goes straight to `approved` with the current
catalogue price attached, the decider recorded as the supervisor himself, and the same assignment scope.
Every existing branch is copied unchanged.

## final-approval switches — every kind has a row, and the route upserts (`0083`)

`POST /admin/final-approvals` used to `UPDATE` only. A kind with no row answered 404, so `expenses`,
`extra_shifts` and `attendance` could not be opened from the API at all: the permission existed and
the switch it depends on was unreachable. The route is an upsert now, `final.expenses` joined the
kind list, and migration `0083` seeds all six kinds closed for databases that already ran `0078`.
`tests/final-approval-settings.integration.test.mjs` fails if a `final.*` key appears without a kind,
and walks every kind open and closed through the route.

## final.expenses — the supervisor decides the expense (`0082`)

With `final.expenses` granted and the `expenses` switch open, the assigned General Supervisor's
approve or reject is the decision (`pending_supervisor -> approved | rejected`) instead of the
hand-off to ops. Three live guards carried the old transition list and all three were extended:
`trg_deduction_transition_allowlist`, `trg_deduction_cap_update` (the 0034 definition),
`trg_employee_expense_approved_monthly_cap`. The actor trigger gained one branch and keeps every
existing rule: no self-approval, an active decider, a reason on rejection, the assignment, the grant
and the switch. The handler checks the monthly cap before approving and refuses with the exact cap,
used, remaining and amount in piasters; the database's own insert guard already keeps the live total
at or below the basic salary, so an over-cap approval is unreachable through the API and the check
stays as defence in depth. `tests/expense-final-approval.integration.test.mjs` walks all of it.


## Correction: the live trigger definition is the reference (`0082`, not deployed as first drafted)

The first `0082` rebuilt `trg_deduction_cap_update` from `0034`. The live definition is `0042`, which
carries the lateness-reservation gate and the salary-cap block, and the draft dropped both. The slice
was rejected before deployment and rebuilt from `sqlite_master` on a database built from the whole
chain. `tests/deduction-trigger-preservation.test.mjs` now fails if any of those blocks, or the
trigger order that keeps `DEDUCTION_TRANSITION_NOT_ALLOWED` as the answer for a forbidden transition,
goes missing.

## Employee app surface (`0084`)

The six routes the employee app needs, plus the ready EGP strings on every amount it reads.
`GET /attendance/preview` answers the whole punch screen from the server (nearest site, distance,
inside the fence, the shift, the window, what was punched today, the next action). `POST
/attendance/{id}/objection` records an objection, moves the day to `pending_review` and refuses a
closed month with `409 MONTH_CLOSED`; `GET /me/objections` and `POST /attendance/objections/decision`
complete it. `GET /me/devices` and `DELETE /me/devices/{id}` give the device screen; a removal is its
own record because the device guard accepts no self-decision, and the current device cannot be
removed. `POST /app/log` stores an app error with its context scrubbed of anything that looks like a
credential, and `GET /admin/app-logs` reads it behind `audit.read`. `month_status` rides on the
payslip, the money summary and every listed row. `money()` now carries `egp` next to `piasters`, and
the deduction, extra-shift and bonus lists carry `amount_egp` and `month_status` per row. `POST
/attendance/punch` takes an optional `idempotency_key`: the same key and body returns the first answer
with `replayed:true`, a different body is `409 IDEMPOTENCY_KEY_REUSED`.

## Settings as rows, and the admin objection list (`0085`)

`GET /settings` and `PATCH /settings` read and write the one `settings` table: a setting is a row, not
a column in code and not a constant in a handler, so the grace work and the admin settings screen look
at the same place. A write needs `permissions.manage`, a reason of at least five characters, and it
lands an audit event with the before and after values. `GET /admin/objections` lists the objections
with the employee, the punch they are about, the reason and the state, filtered by status and date,
scoped to the supervisor's assigned employees like every other review route.

## Fix: `/auth/me` read a column that does not exist

`/auth/me` selected `removed_at` straight from `devices`, but a removal lives in `device_removals`
(the devices row keeps the ops decision). On staging that made the route answer 500 for every user
with a device. The query now joins `device_removals` like `listMyDevices` does, and the payload is
extracted into `authMe()` in `src/me.ts` so a test calls it directly instead of trusting the router.

## Fix: an objection against an accepted day

An accepted day carries the reviewer who accepted it, and the review guard only allows a fresh
un-review, so the objection was refused with `409 OBJECTION_REJECTED` on exactly the days an employee
most wants to dispute. The objection now clears `reviewed_by`/`reviewed_at` and stamps `updated_at`,
which is the un-review the guard accepts, and the day goes back to `pending_review` with
`review_reason='OBJECTION'`.

## Expense edit and cancel, month movements, service dates (`0086`)

The employee may change or withdraw his own expense before it is decided, inside a window that is a
setting (`expenses.edit_window_hours`, seeded at 24 hours). The deadline is `editable_until` on the
request, and the effective deadline is the earlier of that snapshot and what the policy allows now, so
tightening the policy closes old windows too. An edit cannot rewrite the amount in place — the ledger
guard forbids it by design — so it cancels the old request and files a new one that supersedes it, and
both stay in the record. A withdrawal is not a decision: the actor trigger gained a withdrawal
exception so an employee can cancel his own pending request without tripping the self-approval rules,
and `pending_supervisor -> cancelled` joined the transition allowlist. `GET /me/movements?month=`
lists every movement of the month with its type, date, status and ready EGP string. `/employees/{id}`
carries `service` (hired, terminated) and the approved shift/site changes.

## Ops may approve his own device

Without it the most important account in the company locks itself out the day the phone changes, and
no other account can open it. The exception is limited to approving a device by `ops_manager`: blocking
his own device is still refused, and every other self-approval (money, requests, permissions) is
untouched. The decision lands in the audit trail as `self_device_approved` with its reason, never as an
ordinary approval.


## Fix: `0086` shipped a backfill that a money trigger refuses

The first `0086` ended with `UPDATE expense_requests SET editable_until = ...` to fill old requests.
`trg_expense_requests_no_update` refuses any update on that table, and the migration is atomic, so it
failed on staging and left no trace — but it would have failed on production too. The backfill is gone:
a NULL `editable_until` means "no stored deadline" and the handler uses the current policy measured from
`created_at`, which is the same answer without touching a row. The trigger stays exactly as it is.

The gap that let it through: every other test ran migrations on an empty database, where an `UPDATE`
touches zero rows and no trigger fires. `tests/migrations-on-populated-db.test.mjs` now runs the chain
up to the newest two migrations, seeds a row in every table they touch, then applies them, and a second
test fails if a pending migration `UPDATE`s or `DELETE`s a table that carries a no-update/no-delete
trigger. Both were checked against the old backfill: the first one fails on it and passes without it.

## Lateness grace validation and one auto-checkout constant (no migration)

`lateness_settings.grace_minutes` is money: a negative grace charges minutes that were never late, and
a value the reader silently replaces lets someone believe a setting took effect when it did not. The
reader now refuses a stored grace outside 0–180 by name (`LATENESS_SETTINGS_INVALID`, with the field
and the offending value) and the payroll engine stops with 409 instead of calculating. The writer
accepts the same 0–180; it used to accept up to 240, and the table's own CHECK allows 240, so the
181–240 window was storable and silently used. The four cases (negative, 500, text, 20) are proven on
both sides in `tests/lateness-settings.integration.test.mjs`, and the table's CHECK is proven to stop
the three impossible values before they land.

`AUTO_CHECKOUT_MINUTES` was written twice, in `src/attendance.ts` and `src/scheduled.ts`. It now lives
in `src/attendance-constants.ts`, so a change cannot land in the punch path but not in the nightly job.
No migration, no behaviour change other than the refusal above.

## Single grace in the lateness engine (no migration)

> The band change below (migration `0088`) is an **engineering default awaiting the owner's approval**,
> not his decision. It must not reach production before he agrees; staging already has it.

The old server applied the grace once, at the punch: `late_minutes = max(0, raw − grace)`, and charged
exactly that. The new engine subtracted a second grace inside `deriveChargeableLateMinutes` and a third
inside the band selection, so 20 minutes late with a 15-minute grace was charged nothing instead of 5.
Both subtractions are gone; `tests/lateness-single-grace.test.mjs` pins the old arithmetic for every
case that matters, including the band edges. The seeded band boundaries were written for the
double-grace world and are left alone: they are money, so changing them is the user's decision.

## The employee app gets its money fields and one door decision (no migration)

`/attendance/me` now carries, per day, `day_value`, `lateness_deduction` and `day_net`, each with
`amount_piasters` and a ready `amount_egp`. The day value is one thirtieth of the frozen base salary
(`(base+15)/30`, the engine's rounding) and the lateness charge is the engine's own
`calculateMonthlyLatenessReservation` for that day, so the row and the payslip cannot disagree.
`/auth/me` and `/auth/permissions` now answer `app_access`, decided by the server from
`APP_ACCESS_KEYS` (self.view, self.attendance.read, attendance.punch); the app shows the door or the
refusal and never reads the key list itself.

`/attendance/me` also answers `summary` for the requested month (the current Cairo month when none is
named): the total day value, the total lateness charge and the net, each with `_piasters` and `_egp`,
added from the same per-day figures the rows carry. The app no longer adds money on the phone. A month
with no payroll snapshot answers nulls, never zeros.

Absence days now appear in `/attendance/me` as rows (`status: "absent"`, zero value, zero lateness, zero
net), read from the day calculation's `derivation.absence_dates` — the same source the payroll engine
uses, so there is no second source of truth. The `summary` block is the payslip's own figures (the
month's base pay and the lateness reservation), not a second sum: absence is already inside the base pay
through payable days, so it is not subtracted twice.

Every day row carries `can_object`, decided by the server with the objection route's own rules (a real
recorded row, its month open, no objection already open) — the app never infers it from a null id.
Absence rows carry `null` shift snapshots rather than empty strings, so "no shift" reads as missing
rather than as a value.

## The rest day and the rest budget are the server's answers (no migration)

`/leave/mine` now answers three things the employee screen used to work out for itself.
`fixed_day` is the employee's fixed weekly rest day as `{weekday, name, source}`: the weekday number
(0 = Sunday), its name, and where the answer came from. `source` is `salary_snapshot` when the month
has a frozen payroll snapshot, because that is the schedule the payroll engine will actually read;
otherwise it is `rest_schedule`, the live `employee_weekly_rest_schedules` row in force at the end of
the month. `null` means the employee has no rest day on record, and the screen shows that instead of
inventing one; `month_limit` is `null` in that case too, because there is no rest budget to report. `month_limit` is the owner's rule as the spec states it (attendance-payroll.md, 16 December): at
most one paid rest day a week and four in a month, so the month limit is 4 and stays 4 in a month that
happens to hold five Fridays. `month_used` is how many approved alternate rest days the month holds. An
approved request that lands on the fixed weekday is the fixed day itself and spends no alternate.
`?month=YYYY-MM` picks the month (the current Cairo month by default) and anything else is refused
with `INVALID_MONTH`.

`POST /leave/weekly-rest` now takes `week_start` (the Monday) plus `weekday` and computes `rest_date`
itself, and `week_start` is optional: with `weekday` alone the server books the nearest upcoming date
for that weekday from today in Cairo, today included. It never falls back to "the current week", since
that can land in the past and turn a clear request into a refusal. The answer carries both `rest_date`
and the `week_start` the server chose, so the screen can show the date it will book. `weekday` may be sent as a number 0-6 or as a name. `rest_date` still works as before. Nothing
is corrected silently: a week start that is not a Monday answers `WEEK_START_NOT_MONDAY`, a weekday
outside 0-6 or not a name answers `INVALID_WEEKDAY`, a date that lands in the past answers
`REST_DATE_PASSED` (409, with the computed date in the body), and a weekday whose date falls outside
the week start's own month answers `REST_DATE_OUTSIDE_MONTH` (400, also with the computed date). A
`rest_date` sent directly and already in the past now answers `REST_DATE_PASSED` instead of the old
`INVALID_REST_DATE`, so both entry points refuse a past day the same way.
`tests/weekly-rest-app.integration.test.mjs` covers both shapes, the refusals and the counts.

## The employee's report is his own route, and the team report stays shut (no code change)

The last open item in `docs/plans/permission-mapping.md` was whether the employee loses "his statistics
and report" now that `/reports/attendance` is guarded by `attendance.read`. He does not. His report is
`/reports/employee/{id}`, whose guard is ownership rather than a key, and he reaches it with no
permission at all. `/reports/attendance` and its PDF twin are the team's view and answer `403` to an
employee even when he names his own `employee_id`. `tests/employee-app-api.integration.test.mjs` pins
all three answers, so nobody reopens the team report to an employee by accident.

## Every money row arrives named and signed (no migration)

The app no longer matches an English enum to choose Arabic text, and never flips a sign. `src/money-labels.ts`
holds the labels in the owner's own words (spec, 16 December): `extra_shift` is "تطبيقات", `bonus` is
"مكافأة", `expense` is "مصاريف" (not "سلفة"), `penalty` is "جزاء", and a lateness charge is "خصم تأخير".
Each row also carries `group` (`extra_shifts`, `bonuses`, `penalties`, `expenses`) so the app can build its
tabs without interpreting anything. A type the server does not know comes back with an empty label, never
with another type's name.

The sign rule now holds on every route that carries a deduction. `/me/payslip` items and its
`requested`/`withheld`/`uncollected` totals are negative, the lateness amount is negative, and
`/finance/deductions` and `/finance/penalties` rows are negative too — so the payslip and
`/attendance/me`'s summary agree as they are, and net = base + earnings + withheld with no sign flipped
on the phone. `/finance/penalty-rules` stays positive on purpose: it lists the price of a rule, not money
leaving a payslip. `money()` normalises `-0` to `0`.

There is no `abs()` on an amount anywhere in the API: the three formatters (`formatPiasters`, `egpText`,
`egp` in expenses) take the absolute value only to print it and put the sign back in front.
`tests/money-labels.test.mjs` pins the labels, the groups, the signs and the zero.

## The month screen reads one list, and every row says what it is (no migration)

`/me/movements` now answers the whole month in one array with `count` and `totals`
(`earnings_piasters`, `deductions_piasters`, `net_piasters`, and `by_group` — the four log tabs
`extra_shifts`, `bonuses`, `expenses`, `penalties`, each `{piasters, egp}`, always present and zero
when empty so an empty tab shows "0.00" rather than a dash). Every row carries `kind`
(`earning`/`deduction`), `type`, `label_ar`, `group`, `date`, `at`, a signed `amount_piasters` with
`amount_egp`, `status` with `status_label_ar`, `description`, `site` and `source_id`. `date` is the
business date — the incident date of a penalty, the day an extra shift was worked — while `at` is when
the row was recorded, normalised to ISO 8601 UTC whichever way SQLite stored it. `description` carries
the reason for a penalty and the employee's own text for an expense.

The lateness charge is now in the list too. It is not a ledger row — the engine keeps it in
`payroll_lateness_reservations` — so the month screen read everything except the one charge the
employee most wants to see. It arrives as `type: "lateness"`, `group: "penalties"`, negative, with
`description` like "تأخير 30 دقيقة".

`site` is on every row and is `null` today: no source table carries a site for a movement
(`extra_shift_requests` has no `site_id` column in this server), so the app must not draw a site
column until that is added.
