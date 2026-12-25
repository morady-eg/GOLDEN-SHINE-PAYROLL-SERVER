# Current implementation status (supersedes older status notes below)

The earlier sections in this document describe implementation stages when they were current. The following is the authoritative status for the current branch:

- Migrations 0034–0035 implement immutable final-pay snapshots, source-level database reconciliation, the approved deduction allocation order (penalty, lateness, expense), and informational-only uncollected deductions (no debt or automatic carry-forward). Migration 0042 and 0045 enforce the monthly per-employee deduction cap, including reserved lateness, at the D1 write boundary. Migration 0049 corrects the final-pay allocation ceiling to frozen base pay (not gross entitlement), so bonus/extra-shift earnings are never consumed by deductions. Migrations 0047–0048 separate Ops-created administrative expenses from employee self-approval and enforce deputy-first payroll approval; Ops fallback is allowed only when no active deputy account exists.
- Migrations 0036–0037 preserve the migration history but retire the post-close manual disbursement tracking table. The system does not record, confirm, or track employee payment/receipt after a payroll period is closed.

- `GET /admin/payroll-periods/final-pay` exposes bounded, ID-keyed final-pay rows with base pay, earnings and requested/withheld/uncollected deductions as line items to Ops/GM/deputy_accounts with `payroll.read`; it verifies each stored source hash and omits actor identity. `POST /admin/payroll-periods/approve` is for deputy_accounts; ops_manager may approve only when no active deputy_accounts user exists, with `approval_mode=ops_fallback_no_active_deputy` stored in the reconciliation and audit record. It requires a clean final-net-pay reconciliation, validates each immutable final-pay JSON hash, computes a deterministic period snapshot digest, and stores an immutable approval record plus audit event. Migration 0043 rejects approval unless the frozen roster and final-pay coverage are complete, the approver is active, is not linked to a roster employee, did not create the period or any final-pay snapshot, and there are no unresolved deductions or lateness blockers. After approval, D1 freezes the reviewed roster and payroll inputs. `POST /admin/payroll-periods/close` remains Ops-only and now requires the deputy approval record at both Worker and D1 boundaries.
- Permission administration now exposes the role catalog and per-user effective permissions. The Ops-only override API can revoke a permission inside the target role ceiling or restore a previously revoked permission to its role default; it cannot grant outside the ceiling or edit the acting Ops account. New/no-op grants are rejected. Migration 0044 enforces active Ops actor/no-self-change rules and writes immutable before/after audit events.
- `GET /finance/audit` is implemented with cursor pagination. Ops can inspect actor identity; GM/deputy_accounts receive actor-masked projections (`محجوب` for user actors and `النظام` for system events).
- Notifications remain unimplemented: there is no notification persistence table, inbox API, read-state workflow, or push-delivery integration. Define the event/recipient matrix and delivery channels before implementation rather than guessing recipients.
- The approval and close actions are separate: deputy_accounts reviews/approves the exact immutable final-pay set; ops_manager performs the irreversible month close. Closing a period is the final action of this payroll system for that month. After closure, the system does not record or track payment/receipt, and does not reopen the month for later activity. Actual payment arrangements are outside the system.
- The current CI suite covers TypeScript, Worker bundle dry-run, Node unit tests, complete local Miniflare D1 lifecycle tests (final-pay, deputy approval, self-approval rejection, immutable approval/period identity, close), a concurrent deputy-vs-independent-Ops approval race (exactly one approval/audit row), and concurrent D1 deduction-cap writes, plus SQLite migration/financial-invariant tests. This validates the local D1 runtime, not the remote Cloudflare production database. Remote D1 batch rollback, concurrent duplicate Worker requests and staging end-to-end behavior remain release blockers.

- Migration 0046 adds a separate `general_supervisor_identity` mapping. GS accounts remain `users.employee_id = NULL` and have no home site; this mapping is used only to compare the GS account with employee records for self-action prevention. It does not determine supervisor scope. Scope remains active assignment rows and may span sites. Ops sets the mapping through `POST /admin/general-supervisor-assignments` with `action: "set_identity"`; GS actions fail closed until a mapping exists. Migration 0050 applies the same identity check in D1 triggers.
- Migration 0047 marks Ops-created administrative expenses with `admin_created=1`. The creating Ops account may complete the Ops decision only when the beneficiary is a different employee; both Worker and D1 reject a linked employee approving or creating a deduction against their own employee record.
- Weekly-rest approval checks for an already-approved request for the same employee/week and returns `WEEKLY_REST_ALREADY_APPROVED`; the existing partial unique index remains the concurrency backstop. Weekly-rest pay does not require a five-day attendance threshold.
- API CORS handles `OPTIONS` before authentication. The default is wildcard origin for bearer-token requests without cookie credentials; deployments may set `CORS_ALLOWED_ORIGINS` to a comma-separated allowlist. Unhandled Worker exceptions are logged with a request ID, method, path and CF-Ray without logging credentials or employee records. Stale auth rate-limit rows older than one day are cleaned opportunistically.
- CI imports all five previously extensionless route modules under Node ESM and runs the payroll and D1 suites. CI also rejects edits to migration files already present on main. Staging is manual and main-only; it applies the complete pending migration chain before deploying the Worker.
- **Suspended employee recovery:** the new assignment API supports `action: "preserve_suspended"` to store an Ops-confirmed inactive supervisor assignment, and a later `action: "assign"` restores that same row after reactivation. Migration 0041 had already cleared legacy `employees.supervisor_employee_id` values for suspended employees without preserving their assignments; those historical links cannot be inferred and must be restored from a pre-0041 backup or an Ops-confirmed mapping.
- **Unresolved policy confirmation:** the reported “four per month” count cap is not represented in the current source contract. The capped category and whether rejected/cancelled requests count must be confirmed before implementing it; do not assume it is enforced.
- A manual production workflow now exists, but it has not been run. It requires the `production` GitHub Environment to have required reviewers and the `PRODUCTION_WORKER_NAME`, `PRODUCTION_D1_DATABASE_NAME`, `PRODUCTION_D1_DATABASE_ID`, `PRODUCTION_CORS_ALLOWED_ORIGINS`, `PRODUCTION_BASE_URL`, and Cloudflare credentials to be configured. It refuses to run off `main` or without typing `DEPLOY`.

- No remote D1 database or Worker has been changed or deployed. Do not merge or deploy until the remaining release blockers have been validated.

---

# Financial API Contract (Design Gate)

Status: implementation includes immutable final-pay snapshots and an Ops-only period-close API. Closure requires complete roster final-pay coverage and all database guards. Closing ends this system's responsibility for that month; no post-close payment/receipt tracking is provided.

This contract is deliberately stricter than the current database primitives. The Worker must not expose a generic "insert deduction" endpoint until every source type has a server-owned source record and a deterministic amount calculation.

## Current verified foundation

- `payroll_periods` is unique by `month_key`; it can only be closed by an active `ops_manager`, and pending deductions block closure.
- `payroll_period_employees` stores an immutable base-salary snapshot in integer piastres. Migration 0020 verifies the snapshot against the latest effective `employee_salary_history` row by the last day of the payroll month, including source ID, amount, month key and calculation metadata. It rejects any mid-month salary change in that month with `PAYROLL_SALARY_PRORATION_RULE_REQUIRED`, except the employee's first salary-history row when its effective date exactly matches `hired_at`; attendance days still determine payable days for a new hire. This is intentionally fail-closed for salary changes until the 30-day proration and rounding policy is specified. Migration 0021 prevents later salary-history inserts from changing any existing employee snapshot or affecting a closed payroll month; future-dated salary changes remain allowed. Migration 0022 rejects any salary-history effective date before employment, while allowing the first salary row to be effective on the hire date even when entered later. Later rows remain strictly chronological and cannot be backdated through the API. Migration 0023 validates hire dates on employee creation/update and makes the hire date immutable after salary history, snapshots, attendance, weekly-rest, expense or penalty history exists. Employee profile updates that omit `hired_at` preserve the existing value.
- `employee_weekly_rest_schedules` stores each employee's fixed weekly rest day as immutable, chronological, effective-dated history. Weekday numbering is Sunday=0 through Saturday=6. Ops is the only writer; first-time setup may be backfilled to the hire date only when no payroll snapshot, attendance day or weekly-rest request would be rewritten. Later changes are forward-only, audited, and cannot affect any period already snapshotted. Payroll snapshot creation fails closed unless a schedule covers the employee's first eligible day and records the relevant schedule timeline in its source JSON. Migrations 0025–0026 preserve shift code/name/times/grace, assigned site and IANA timezone. Rows that existed before these snapshots are explicitly marked `legacy_backfill` because their original values cannot be reconstructed; payroll calculation rejects those rows until a true assignment-time snapshot exists. New assignments are marked `captured_at_assignment`, and later shift or site-timezone edits cannot rewrite their historical attendance window. Migration 0028 adds append-only assignment-closure events so Ops can end an open assignment and start a replacement without mutating the original row; attendance and completed payroll calculations prevent retroactive closure. `POST /admin/payroll-periods/calculate` now runs the tested payable-day derivation for selected snapshotted employees and saves immutable day/base-pay results with source hashes and source JSON. A lease-backed calculation lock freezes attendance, weekly-rest requests and new overlapping shift assignments while calculation runs and after it completes. `GET /admin/payroll-periods/calculations` returns the saved summary without actor identity, using a bounded employee-ID cursor. Migration 0027 blocks closing a period if any existing employee snapshot lacks a saved day calculation. This is base-pay calculation only; it does not calculate net pay or apply deductions.
- `deduction_ledger` stores immutable source identity and integer-piastre amounts.
- Migrations 0012–0016 require request correlation IDs, reject self-approval, force employee-originated requests into supervisor review, validate supervisor handoff against the employee's direct supervisor and site, write append-only approval/audit events, add ops-only chronological immutable salary source history with an Ops-only idempotent Worker writer, require active ops attribution plus audit for payroll snapshot inserts, and audit payroll period creation/closure with distinct request IDs. Migration 0018 tightens the state machine: GS can only hand off `pending_supervisor` to `pending_ops`; GS cannot reject, cancel, approve, or edit the financial request. Ops cannot decide while the request is still `pending_supervisor`.
- Migration 0017 adds an immutable `expense_requests` source table. It binds each expense source to one employee, one immutable period-employee snapshot, an integer-piastre amount, its creator and request ID; a ledger expense insert must match all of those values exactly. Source creation is audited. The Worker expense request route creates source + ledger + idempotency result in one D1 batch; Ops read visibility includes `pending_supervisor` from creation.
- Migration 0019 adds immutable, versioned `penalty_rules` and immutable `penalty_requests`. Only Ops can create sequential effective-dated rule versions; a new version must start later than every prior version. Earlier open-ended versions are automatically superseded for later incident dates, and source validation only accepts the latest version effective on the incident date. An active general supervisor can propose a penalty only for an active direct report in the same site, in an open payroll month matching the incident date, and not before the employee's hire date. The proposal amount must exactly match the selected server-owned rule version. The ledger penalty insert must match the source, employee, snapshot, amount, creator and request ID. Rule and proposal creation are audited. The Worker now exposes the penalty rule catalog, Ops-only immutable rule-version creation, supervisor proposal creation, scoped penalty reads and Ops decisions. Proposal source + ledger + idempotency result are inserted in one D1 batch. The full net-pay calculation and deduction-application engine remain unimplemented.

## Non-negotiable API rules

1. Actor identity, role, linked employee, site and supervisor scope come only from the authenticated server session and current database rows. Ignore/reject client-supplied actor fields.
2. Generate a UUID request ID on the server for every mutating request. Never accept a caller-selected actor or request ID as authoritative.
3. Use integer piastres end-to-end. Reject floats, strings masquerading as amounts, zero, negatives and values outside SQLite safe integer bounds.
4. Never accept a client-provided amount as the financial source of truth. Derive the amount from a persisted source record and server-side calculation.
5. Every mutation checks the payroll period is open and the period employee snapshot belongs to the same employee and period.
6. Enforce the monthly cap across all reserved ledger states: `pending_supervisor`, `pending_ops`, `approved`, `applied`. A rejection/cancellation releases the reservation; an applied item remains counted.
7. Approval is a compare-and-set transition. Only the database transition trigger decides whether the actor may make it. A creator cannot decide their own item.
8. State change and audit must be one D1 atomic unit. If the audit insert fails, the state change must fail. A zero-row conditional update is a conflict, not success.
9. List/read responses must be permission-gated and row/site-scoped in SQL, not filtered after fetching. Ops must see every in-scope financial request from creation, including `pending_supervisor` items while GS review is in progress. This visibility is read-only: Ops cannot approve/reject/cancel until GS hands the item off to `pending_ops`. GS sees only direct reports in the active site and can perform handoff only.
10. GM and deputy_accounts responses must omit approver/requester identity and any actor user IDs. Return role-neutral status and timestamps only. Do not expose raw audit JSON to these roles.
11. Closed periods are immutable. Corrections after close require a separately designed compensating entry in a later open period; never reopen or rewrite the closed snapshot.
12. Idempotency is required for create/apply operations. Same key + same request hash returns the stored result; same key + different hash returns 409.

## API route surface and implementation status

| Method and path | Intended access | Contract |
|---|---|---|
| `GET /admin/payroll-periods` | `payroll.read` for Ops/GM/deputy | **Implemented.** Lists period metadata and deputy-approval status only; no creator/closer/approver identity is returned. |
| `GET /admin/payroll-periods/final-pay?period_id=UUID` | `payroll.read` for Ops/GM/deputy | **Implemented.** Returns bounded employee-ID keyed final-pay summaries with line-item earnings/deductions and approval metadata; validates source hashes and omits actor identity. |
| `POST /admin/payroll-periods/approve` | active `deputy_accounts` or an independent `ops_manager` with `payroll.approve` | **Implemented.** Approves only a fully reconciled, complete final-pay roster. The approver cannot be the period creator, a final-pay snapshot creator, or a linked roster employee. Persists a deterministic snapshot digest and immutable audit record; D1 freezes the reviewed period inputs. |
| `POST /admin/shift-assignments` | active `ops_manager` with `shifts.manage` | **Implemented.** Captures shift definition, site, timezone and provenance. If an open assignment exists, closes it through an append-only closure event the day before the new assignment; attendance already recorded after that boundary or a completed calculation affecting the range blocks the change. |
| `POST /admin/payroll-periods` | active `ops_manager` with `payroll.calculate` | **Implemented.** Creates an open month with a server-generated ID/request ID and an idempotency key. |
| `POST /admin/payroll-periods/snapshots` | active `ops_manager` with `payroll.calculate` | **Implemented.** Creates snapshots for 1–50 selected employee IDs. Salary and source version are read from D1; no salary amount is accepted from the caller. Requires a salary source effective by month end; a mid-month source is accepted only when it is the employee's first salary row and exactly matches `hired_at`. Other mid-month salary changes are rejected. The whole batch is written atomically with an idempotency result. |
| `POST /admin/payroll-periods/calculate` | active `ops_manager` with `payroll.calculate` | **Implemented (payable days + base pay only).** Requires an open, completed calendar month and existing salary/rest snapshots for 1–50 employees. Derives payable days from accepted/rejected/pending attendance, effective weekly-rest schedule, approved one-off rest and immutable shift/site/timezone assignments with assignment-time provenance. Missing punches become absences only after shift end + six hours; unresolved source gaps block the calculation. A legacy shift assignment whose historical provenance cannot be proven is blocked with `PAYROLL_SHIFT_SNAPSHOT_PROVENANCE_REQUIRED`. The payroll month always uses a 30-day basis: for a full-month employee in a 31-day calendar month, payable base days are capped at 30; working day 31 adds no extra pay, but an absence on day 31 is still included in `absence_dates` and deducts one daily rate (monthly base ÷ 30). The date is separately recorded in `derivation.excluded_calendar_dates` to mark that it cannot increase payable days. A partial hire after day 1 can have at most 30 actual calendar dates remaining, so day 31 is included when it falls within that employee's hire period. February (28 or 29 days) still pays the full 30-day basis for a full-month employee; only actual calendar absences are deducted. Partial-hire months count accepted attendance plus fixed/approved rest dates that actually occur between hire date and calendar month end. Calculates monthly base × payable days ÷ 30 with integer half-up rounding. Writes immutable results, source JSON/hash and audit records atomically. Idempotent; a lease-backed lock freezes source rows during calculation and after completion. Does not calculate deductions, bonuses, expenses or net pay. |
| `GET /admin/payroll-periods/calculations?period_id=UUID` | `payroll.read` for Ops/GM/deputy | **Implemented.** Returns saved day/base-pay summaries and source hashes only, with bounded cursor pagination; no creator/approver identity or raw source JSON. |
| `GET /admin/payroll-periods/reconciliation?period_id=UUID` | `payroll.read` for Ops/GM/deputy | **Implemented (read-only structural reconciliation).** Compares frozen roster, salary snapshots and day calculations; returns base salary/base-pay totals and deduction totals by category/status using exact BigInt aggregation over integer-piastre strings (no SQLite SUM overflow or floating-point conversion). It reports pending and approved-unapplied blockers, late-attendance days/minutes and the exact monthly lateness deduction total using per-employee BigInt accumulation and one half-up piastre rounding, and explicitly reports unimplemented bonus, extra-shift and carryover sources as final-net-pay blockers. It never labels base pay as net pay. |
| `GET /finance/periods` | `payroll.read` | List period metadata only; bounded month range and pagination. |
| `GET /finance/periods/:period_id` | `payroll.read` | Period status and counts; no salary or actor identity unless separately authorized. |
| `GET /finance/periods/:period_id/employees` | `payroll.read` | Immutable period-employee snapshots; response fields are role-filtered. |
| `GET /finance/deductions` | employee self, GS review scope, `expenses.read` / `penalties.read` | **Implemented.** Employee sees own rows; GS sees direct reports in the same site; Ops sees all expense and penalty states from creation, including `pending_supervisor`; GM/deputy receive no actor identity fields. Filters are bounded by month/category/status and limit. |
| `POST /finance/expenses` | employee self-request | **Implemented.** Accepts amount in integer piastres, description and idempotency key. Employee and current open payroll snapshot are session/D1-derived; immutable expense source + `pending_supervisor` ledger + idempotency result are inserted in one D1 batch. GS cannot create or financially decide the request. Ops-originated admin expenses are not implemented. |
| `POST /admin/expenses` | active `ops_manager` with `expenses.admin` | **Implemented.** Creates an immutable expense source + `pending_ops` ledger + idempotency result in one D1 batch for an active employee with an open payroll snapshot. A different Ops account must decide it; creator self-approval is blocked. |
| `GET /admin/employee-weekly-rest?employee_id=UUID` | active `ops_manager` with `weekly_rest.manage` | **Implemented.** Returns the current effective weekly rest day and immutable history for one employee. |
| `POST /admin/employee-weekly-rest` | active `ops_manager` with `weekly_rest.manage` | **Implemented.** Accepts employee ID, weekday number (Sunday=0…Saturday=6), effective date and idempotency key. First setup can be backfilled no earlier than hire date only if no payroll snapshot, attendance day or weekly-rest request would change; subsequent changes must be future-dated and strictly chronological. Database triggers enforce Ops actor, employee/hire-date validity, snapshot protection, immutability and audit. |
| `POST /admin/employee-salaries` | active `ops_manager` with `payroll.adjust` | **Implemented.** Creates an immutable salary-history source in integer piastres; employee, actor and request ID are server-validated/generated. The first salary row may be effective on or after `hired_at`, including a past hire date entered later. Every subsequent row must be strictly later than the latest salary row and not earlier than Cairo today. The operation is idempotent and audited by the database trigger. |
| `GET /finance/penalty-rules` | `penalties.create` or `penalties.read` | **Implemented.** Returns only the latest rule version effective on the requested Cairo date; no rule actor identity is exposed. |
| `POST /admin/penalty-rules` | active `ops_manager` with `penalties.manage` | **Implemented.** Creates the next immutable rule version; server assigns ID, version and request ID. Requires an idempotency key. Non-sequential or non-monotonic versions are rejected; later versions supersede earlier versions from their effective date. |
| `POST /finance/penalties` | active general supervisor proposing for own direct report | **Implemented.** Accepts employee ID, rule ID, incident date, reason and idempotency key only. Employee scope, payroll snapshot, rule version and amount are resolved from authenticated server context + D1; proposal + ledger + idempotency result are inserted in one D1 batch. Ops sees the proposal immediately and decides only from `pending_ops`. |
| `GET /finance/penalties` | `penalties.read` or supervisor proposal scope | **Implemented.** Ops sees all proposals; GS is limited to own direct reports/site; GM/deputy responses omit actor identity fields. |
| `POST /finance/penalties/decision` | active `ops_manager` with `penalties.decide` | **Implemented.** Approve/reject/cancel only from `pending_ops`; DB trigger enforces active actor, no self-approval, and required rejection/cancellation reason. |
| `POST /finance/deductions/decision` | GS handoff or Ops decision | **Implemented.** GS may only hand off an expense from `pending_supervisor` to `pending_ops` for own direct report in the same active site. Ops may approve/reject/cancel only after `pending_ops` (or cancel an approved item), never before handoff, and never their own item. Rejection/cancellation requires a reason. |
| `POST /finance/deductions/:id/apply` | `payroll.calculate` / ops-only finalization | Apply only approved items as part of a period calculation transaction; idempotent and snapshot-versioned. |
| `POST /admin/payroll-periods/close` | active `ops_manager` with `payroll.close` | **Implemented.** Close only after deputy_accounts approval exists and all database close guards pass. Irreversible. |
| `GET /admin/permissions/catalog` | Ops with `permissions.read` | **Implemented.** Returns the permission catalog and role ceilings. |
| `GET /admin/users/permissions?user_id=UUID` | Ops with `permissions.read` | **Implemented.** Returns role ceiling, explicit overrides and effective permissions for one user. |
| `POST /admin/permissions/override` | Ops with `permissions.manage` | **Implemented.** Revoke within the target role ceiling or restore an existing revocation; requires reason and idempotency key; self-change is blocked and D1 writes audit history. |
| `GET /finance/audit` | Ops/GM/deputy_accounts with `audit.read` | **Implemented.** Cursor-paginated audit events; GM/deputy actor identity is masked, Ops may inspect it. |

Rows marked **Implemented** have Worker handlers. All other rows remain proposed only and must not be treated as available endpoints.

## Request/response constraints

### Create source-backed deduction

The request identifies a source record, not an amount or actor:

```json
{
  "source_type": "expense",
  "source_id": "UUID",
  "idempotency_key": "client-generated-opaque-key"
}
```

The Worker must:
- resolve the source row and target employee from D1;
- validate the source's current workflow state and that it has not already been ledgered;
- resolve the open payroll period using the server's Cairo business-date rules;
- resolve the immutable payroll-period employee snapshot;
- calculate or retrieve the source amount in integer piastres from trusted server data;
- insert the ledger row with the server-derived actor, initial status, and server-generated request ID;
- rely on unique source identity and cap triggers as final database guards;
- write the idempotency result atomically with the ledger creation.

If the source record or amount cannot be resolved, fail closed. Never accept `amount_piasters`, `employee_id`, `payroll_period_id`, `created_by_user_id`, `role`, `site_id` or `supervisor_id` from the caller as authoritative.

### Decide a deduction

```json
{
  "decision": "handoff | approve | reject | cancel",
  "reason": "required for reject/cancel"
}
```

The target deduction ID is in the URL. Actor identity and role are session-derived. The Worker reads the current row, validates the requested transition and role, then executes a conditional update that includes the expected old status. The database triggers remain the final authority. Return 409 on stale state or a concurrent decision.

### Apply

Apply must not be an independent arbitrary status flip. It must be coupled to a deterministic payroll calculation/snapshot write, with the calculation version and source IDs recorded. Until that engine and its atomicity tests exist, keep this route disabled.

## Required implementation prerequisites

These are blockers, not optional polish:

- Actual D1 integration/concurrency tests for expense and penalty routes: batch rollback, duplicate idempotency, Ops visibility, GS handoff, Ops decision atomicity and actor masking. Worker handlers and local SQLite source/state invariants exist, but live D1 behavior has not been exercised.
- **Payable-day and base-pay calculation:** `src/payroll-days.ts` and `src/payroll-math.ts` are wired to `POST /admin/payroll-periods/calculate`. Results are stored in immutable `payroll_day_calculations` with a source hash and full source snapshot. A lease-backed lock freezes attendance, weekly-rest requests, new overlapping shift assignments and assignment closures during/after calculation; expired/failed locks can be released and retried. A period cannot close while any existing period-employee snapshot lacks a saved day calculation. Node tests cover full months, February normalization, new hires, rejected attendance even on a rest day, day-31 no-extra-pay and absence deduction, leap February and partial February, missing attendance, approved-rest overlap, pending review and overnight shifts; DB tests cover result immutability, source freeze, audit and close prerequisite.
- **Approved base-salary arithmetic:** `monthly_salary_piasters × payable_days ÷ 30`, with a 30-day payroll month and one final round to the nearest piastre (exact half-piastre rounds up). The implementation uses `BigInt` integer arithmetic and rejects invalid inputs/overflow. This calculates base pay only; lateness, penalties, expenses, bonuses, extra shifts, carryover and net pay still require separate source-backed rules and atomic application. Mid-month salary changes involving two salary rates remain blocked pending an allocation rule. Complete employee-roster coverage is enforced by migration 0030; a final reconciliation/close API is still not implemented.
- The attendance lateness rule and monthly per-employee integer-piastre rounding are implemented; wiring the amount into the immutable final-pay and deduction-cap engine remains outstanding.
- Carryover rules and proof that carryover reservations count against the destination month's cap.
- Full net-pay engine: deduction/bonus/extra-shift source reconciliation, carryover, monthly cap, immutable net-pay result and parity tests. The current immutable day/base-pay result is not a final payslip.
- Response schemas proving GM/deputy actor masking on every financial and audit read.
- Permission catalog additions and route-level permission + row/site-scope tests.

## Explicitly prohibited shortcuts

- Do not expose the ledger as a client-writable generic table.
- Do not trust a client-supplied amount, employee, period, status, actor, role or site.
- Do not treat `ops_manager` as permission to bypass caps, period closure, source validation, audit or self-approval.
- Do not let employee-created requests skip supervisor review by choosing `pending_ops`.
- Do not expose raw approval events or actor IDs to GM/deputy_accounts.
- Do not deploy or apply migrations to remote/production D1 as part of this work.


### Employee end-of-service date (migration 0029)
- `employees.terminated_at` records the employee's **last day of service, inclusive**. That date remains eligible for attendance, approved/fixed weekly rest, and absence deduction; dates after it are outside the employment window.
- A terminated employee cannot enter a payroll snapshot without a valid end date. Legacy terminated rows must be explicitly backfilled with the real last service day; the migration does not guess historical dates.
- The end date is copied into the immutable salary snapshot and payroll calculation source hash. It cannot be changed after a payroll snapshot exists.
- Attendance after the recorded end date is rejected by database triggers and also causes calculation to fail closed if legacy inconsistent rows exist.
- If service ends before the first day of a payroll month, that employee is not eligible for that month's payroll snapshot.


### Complete payroll roster (migration 0030)
- Before salary snapshots, Ops must freeze the period roster with `POST /admin/payroll-periods/roster` using `period_id` and `idempotency_key`. The roster is generated server-side from every active, suspended, or terminated employee whose service window intersects the month; caller-supplied employee IDs do not define eligibility.
- The employee set is immutable after freeze. New employees or changes to hire date, termination date, or employment status that could alter an open frozen roster are rejected until the period is closed.
- Read the frozen roster using `GET /admin/payroll-periods/roster?period_id=...` (cursor pagination). Snapshot and day-calculation requests remain chunked (maximum 50 IDs) but every ID must belong to the frozen roster.
- Month close is blocked unless every roster employee has exactly one salary snapshot and an immutable day calculation, and no extra employee snapshot exists outside the roster. Missing service dates for active/suspended employees or terminated employees are rejected before freezing; no employee is silently omitted.


### Payroll reconciliation and close safety (migration 0031)
- Migration 0031 blocks closing a period while any deduction ledger row remains `approved`; it must transition to `applied` first. Existing pending-supervisor/pending-Ops close rejection remains unchanged.
- `GET /admin/payroll-periods/reconciliation?period_id=...` is a read-only structural reconciliation. It reports roster/snapshot/calculation coverage, total salary snapshots, calculated base pay, and ledger totals by category and workflow status. Money totals are serialized as integer-piastre decimal strings to avoid JavaScript floating-point rounding.
- `structural_reconciliation_ready` means only that roster coverage and deduction workflow states pass this structural check. It is **not** authorization to pay or close a month.
- Final net pay is still unavailable. Bonuses, extra shifts, carryover, and the atomic application of approved deductions into an immutable final-pay result still require their own source-backed rules and engine. Do not infer net pay from base pay minus the currently visible ledger.


### Company-wide lateness grace rule
- Attendance clock-in now applies a fixed 15-minute grace period, regardless of the shift catalog's legacy grace setting. The attendance row stores the grace value used for that punch.
- The persisted `late_minutes` field remains minutes beyond the captured shift grace. Payroll reconstructs actual lateness as `late_minutes + grace_minutes_snapshot` before applying the company rule: 0–15 actual minutes = 0 chargeable minutes; above 15 = charge all actual minutes from minute one.
- A legacy row with zero stored late minutes and a captured grace greater than 15 is ambiguous: the old counter may have discarded lateness between 16 minutes and that larger grace. Payroll reconciliation flags it and refuses to price it rather than guessing.
- Reconciliation reports actual late minutes, chargeable late minutes and the monthly lateness deduction total in integer piastres. The amount uses daily salary ÷ 480 (monthly salary ÷ 14,400); each employee's chargeable minutes are accumulated for the month and rounded once to the nearest piastre, with exact half-piastre rounded upward. The implementation uses BigInt arithmetic.

### Reconciliation hardening
- The reconciliation endpoint no longer uses SQLite `SUM()` for monetary totals. It reads integer-piastre values as decimal strings and aggregates them with JavaScript `BigInt`, avoiding SQLite 64-bit aggregate overflow and floating-point loss.
- It inspects immutable attendance snapshots embedded in day calculations and reports actual late minutes, chargeable late minutes, late-attendance days and the monthly per-employee lateness deduction total. The amount is calculated for reconciliation only; it is not yet applied to an immutable final-pay result or deduction cap.
- The report explicitly identifies bonus, extra-shift and payroll-carryover sources as not implemented. These are blockers, not assumed zero values. The final net-pay result remains unavailable.


### Lateness eligibility and source integrity
- Rejected attendance is an unpaid absence and is excluded from lateness-minute and lateness-money totals, preventing a second deduction for the same rejected day. Only accepted attendance contributes lateness deductions; unresolved attendance cannot be used for payroll calculation.
- Reconciliation verifies each immutable day-calculation source JSON against its stored SHA-256 hash before reading salary or attendance values. Missing/invalid lateness counters fail closed rather than being treated as zero.


### Monthly lateness cap reservation (migration 0032)
- Every immutable payroll day calculation now carries a monthly lateness reservation derived only from accepted attendance. Rejected attendance is an unpaid absence and is not charged again as lateness.
- A ready reservation stores the employee's summed chargeable minutes and one final half-up piastre amount. Ambiguous legacy grace data or incomplete counters create a blocked reservation; the system does not assume zero.
- The immutable reservation is linked to the exact day-calculation ID and source hash, audited, and checked against the salary snapshot. Expense and penalty cap triggers now include the reserved lateness amount, and fail closed when a calculation has no ready reservation.
- Month close requires complete ready lateness reservations. It is also temporarily blocked with `PAYROLL_FINAL_PAY_ENGINE_NOT_IMPLEMENTED` until the immutable final-net-pay engine and complete roster result coverage are implemented. This is intentional: a month must not close with only base-pay calculations.


### Applications and bonuses (migration 0033)

- extra_shift_catalog is an Ops-created immutable catalog. Every catalog item has one or more immutable extra_shift_prices versions, stored as integer piastres with a forward-only effective date. Price changes create a new version; historical prices and already-approved earnings are never rewritten.
- An employee may request an application only for their own employee record. The request starts at pending_gs. A general supervisor may create the request on behalf of an active direct report in the same active site; that request is recorded with source_kind='gs_on_behalf' and is automatically marked administratively confirmed (confirmation_mode='gs_creator_auto'). It still starts at pending_ops and is not financially approved.
- For employee-originated requests, GS may confirm or reject execution. Confirmation moves pending_gs to pending_ops; rejection requires a reason. GS cannot set the amount, choose a price version, or approve financially.
- Ops alone may approve/reject a request in pending_ops. Approval resolves the latest price version effective on the Cairo business date at the decision timestamp (the stored decision timestamp is Cairo-local so the SQLite effective-date guard and Worker selection use the same date), stores the price-version ID and amount on the request, and creates exactly one immutable payroll_earnings row through a database trigger. A creator cannot make the Ops decision, and an Ops account linked to the target employee cannot approve that employee's application. Duplicate source earnings are blocked by UNIQUE(earning_type,source_id).
- Ops creates a bonus award directly with employee, open payroll month, integer-piastre amount and mandatory reason. The database validates the active Ops actor, blocks an Ops account from awarding its own linked employee, and checks the matching payroll snapshot before writing the immutable bonus_awards source, and creates one immutable positive earning. This is a direct Ops award (not a GS workflow); all creation is audited.
- payroll_earnings is a positive-earning ledger, separate from deduction_ledger. Its rows are source-linked, integer-piastre, immutable and audited. It is not yet included in a final-net-pay result because that engine is still blocked; do not treat base pay or the current reconciliation as net pay.
- Role ceilings: employee may request and read their own application/bonus views; GS may confirm employee-originated applications in direct-report/site scope and create on-behalf requests; GM and deputy_accounts are read-only; Ops alone may manage catalog/prices, approve applications and create bonus awards. extra_shifts.manage and bonuses.manage are no longer in the GM ceiling.
- Implemented routes: POST /finance/extra-shifts, POST /finance/extra-shifts/confirm, POST /finance/extra-shifts/decision, GET /finance/extra-shifts, GET /finance/extra-shifts/catalog, POST /admin/extra-shifts/catalog, POST /admin/extra-shifts/prices, POST /admin/bonuses, and GET /finance/bonuses.
- The month-close guard rejects a period with unresolved application requests. Existing final-pay close gate continues to block all closes until every roster employee has a final-net-pay result. Earnings do not become paid merely because an application or bonus was approved.
- Important remaining gate: application/bonus earnings are now persisted and audited, but the final-pay engine must explicitly include payroll_earnings in employee totals, immutable payslip snapshots and complete roster reconciliation before month close can ever be enabled. This work has not enabled payroll close or deployment.
