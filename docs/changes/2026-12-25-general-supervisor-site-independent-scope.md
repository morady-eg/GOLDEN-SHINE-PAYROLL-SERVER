# General supervisor scope: site-independent assignment model

Date: 2026-12-25
Status: implementation in progress; NOT approved for deployment.

## Confirmed business rule
A `general_supervisor` account is not attached to a work site and does not require an employee record. Its visibility and administrative review scope comes only from explicit employee assignments. Assigned employees may belong to different sites. The role remains non-financial; Ops retains final financial authority.

## Changes made on the isolated review branch
- Added `migrations/0041_general_supervisor_assignments.sql`.
  - Creates `general_supervisor_assignments` keyed by supervisor user and employee.
  - Backfills existing active `employees.supervisor_employee_id` relationships before detaching legacy GS accounts.
  - Clears legacy GS employee links and old employee supervisor pointers only after copying the relationships.
  - Removes the same-site supervisor validation and old mandatory employee-link triggers.
  - Adds DB guards for active GS, active employee, Ops assignment actor, and no deactivation while assignments remain active.
  - Rebinds expense handoff, penalty creation, and extra-shift creation/confirmation database triggers to explicit assignment scope.
- Updated `src/users.ts`: a GS account can be created with `employee_id = null`.
- Added `src/supervisor-assignments.ts`: Ops-only assignment listing, assign, and remove endpoints. Every create/remove writes an audit event with actor, role, before/after, and request ID.
- Updated `src/index.ts`: exposes the assignment endpoints under the Ops-only admin route gate.
- Updated `src/employees.ts`, `src/attendance.ts`, `src/expenses.ts`, `src/weekly-rest.ts`, `src/extra-shifts.ts`, and `src/penalties.ts` to use `session.userId` / `actor.userId` and active assignment rows, without site equality predicates.
- Updated `src/organization.ts`: a GS receives no inferred site list; legacy employee-supervisor validation no longer enforces site equality.
- Added a D1 migration-chain regression test for a GS with no employee link, assignments spanning two sites, exclusion of unassigned employees, and immediate access removal after assignment deactivation.

## API contract added
- `GET /admin/general-supervisor-assignments` — Ops only; lists active and inactive assignment records.
- `POST /admin/general-supervisor-assignments` — Ops only. Body: `{ action: "assign" | "remove", supervisor_user_id, employee_id }`.
- Assignment changes are audited. No client-supplied site identifier is used as authorization scope.

## Files changed
- `migrations/0041_general_supervisor_assignments.sql`
- `src/users.ts`
- `src/supervisor-assignments.ts`
- `src/index.ts`
- `src/employees.ts`
- `src/attendance.ts`
- `src/expenses.ts`
- `src/weekly-rest.ts`
- `src/extra-shifts.ts`
- `src/penalties.ts`
- `src/organization.ts`
- `tests/d1-migration-chain.integration.test.mjs`

## Known remaining work / release blockers
- Verify the entire migration chain against clean D1 and fix any SQL/runtime failures.
- Add API-level tests proving only Ops can assign/remove, the assignment endpoint audits, and each scoped endpoint denies unassigned employees.
- Review any remaining references to `users.employee_id` and `employees.supervisor_employee_id` for GS-specific behavior.
- Review account deactivation/role changes and employee termination workflows when assignments exist; ensure Ops can remove assignments before those changes.
- Run typecheck, unit tests, D1 integration tests, financial invariants, session invariants, and Worker dry-run.
- Review PR diff and update release gates before requesting merge.

## Validation and release status
- Migration authored; D1/CI validation is running or pending. No claim of success until the corresponding GitHub Actions run completes.
- No production database migration, Cloudflare deployment, secret change, merge, or main-branch write was performed.
- Do not deploy until all release blockers above are closed and the PR is explicitly approved.
