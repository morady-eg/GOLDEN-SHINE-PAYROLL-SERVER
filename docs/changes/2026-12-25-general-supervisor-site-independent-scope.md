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
  - Adds DB guards for active GS, active employee, Ops assignment actor, Ops-only removal, one active GS per employee, Ops-only assignment removal, and no GS account deactivation/role downgrade while active assignments remain. Employee termination remains allowed; historical assignment scope is retained.
  - Rebinds expense handoff, penalty creation, extra-shift creation/confirmation, and weekly-rest request database triggers to explicit assignment scope.
- Updated `src/users.ts`: GS creation requires `employee_id = null`; Ops can convert a linked employee login to GS only by explicitly detaching its employee link.
- Added `src/supervisor-assignments.ts`: Ops-only assignment listing, assign, and remove endpoints. Every create/remove writes an audit event with actor, role, before/after, and request ID.
- Updated `src/index.ts`: exposes the assignment endpoints under the Ops-only admin route gate.
- Updated `src/employees.ts`, `src/attendance.ts`, `src/expenses.ts`, `src/weekly-rest.ts`, `src/extra-shifts.ts`, and `src/penalties.ts` to use `session.userId` / `actor.userId` and active assignment rows, without site equality predicates. Site filters narrow the assigned set; they never widen it. GS may read the site catalog but is not assigned a home site.
- Updated `src/organization.ts`: GS accounts do not infer a home site; employee creation/update rejects the legacy `supervisor_employee_id` field and requires the new assignment endpoint.
- Added D1 regression tests for a GS with no employee link, assignments spanning two sites, exclusion of unassigned employees in the real employee-directory handler, site filters that only narrow assignment scope, single active supervisor per employee, Ops-only assignment/removal, audit events, immediate access removal after assignment deactivation, and migration backfill/detachment.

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
- `tests/gs-assignments.integration.test.mjs`
- `tests/gs-migration-backfill.integration.test.mjs`
- `tests/financial-invariants.sh`

## Known remaining work / release blockers
- Verify the entire migration chain against clean D1 and fix any SQL/runtime failures.
- Add API-level tests proving only Ops can assign/remove, the assignment endpoint audits, and each scoped endpoint denies unassigned employees.
- Review any remaining references to `users.employee_id` and `employees.supervisor_employee_id` for GS-specific behavior.
- Update the Golden Shine Admin client to use `GET/POST /admin/general-supervisor-assignments`; employee create/update requests must stop sending `supervisor_employee_id`. Until the client is updated and tested, do not deploy this API contract change.
- Update the Admin/Employee UI so GS accounts do not display employee self-service or attendance-punch actions.
- Review account deactivation/role changes and employee termination workflows when assignments exist; ensure Ops can remove assignments before those changes.
- Run typecheck, unit tests, D1 integration tests, financial invariants, session invariants, and Worker dry-run.
- Review PR diff and update release gates before requesting merge.

## Validation and release status
- Migration authored; D1/CI validation is running or pending. No claim of success until the corresponding GitHub Actions run completes.
- No production database migration, Cloudflare deployment, secret change, merge, or main-branch write was performed.
- Do not deploy until all release blockers above are closed and the PR is explicitly approved.


## Commit-by-commit work log
The following commits were pushed only to `review/identity-authorization-hardening-20261225`; none were merged to `main`:
- `0b8ad4d`: make migrated assignment attribution nullable for legacy backfill.
- `26e0c4b`: allow GS user creation without employee_id.
- `c24c484`: add assignment management module.
- `a4e691b`: expose Ops-only assignment routes.
- `5435f68`: scope employee directory to assignments.
- `8f302ae`: scope attendance list/review to assignments.
- `b60904c`: scope expense visibility/handoff to assignments.
- `aff1efb`: scope weekly-rest requests to assignments.
- `c565741`: scope extra-shift requests/confirmation to assignments.
- `78926bd`, `18c878c`: migrate penalty API scope and correct query predicates.
- `06b12d0`, `de4e51d`: remove inferred GS site listing and repair helper boundary.
- `b27ef32`, `0f81846`, `dd239e1`, `3c4c294`: migrate DB trigger guards, detach legacy GS employee/site links, and rebind penalty-source guard.
- `bdea4c9`, `7c4d929`, `8a14dd5`, `1135a43`, `372fdd3`, `c217bf2`, `bfae752`, `f5282d8`: add and refine migration/API D1 tests and CI wiring.
- `33e91ca`, `9c5ab28`: seed the new assignment model in financial invariant fixtures and keep the forged-source test on a valid workflow state.
- `976f971`, `24f9d30`: enforce and record Ops-only assignment removal.
- `e95322d`, `67485fd`: keep site catalog readable while making site filtering a narrowing filter within GS assignments.
- `6344c63`: stop writing legacy employee-bound supervisor links.
- `3667660`, `e019ef9`: enforce and test one active GS per employee.
- `ff4def2`, `12b88dd`, `ba5611d`: add legacy-assignment backfill test, include it in D1 CI, and make its assertions runtime-portable.
- `21c4266`: test that the actual user-creation API accepts a GS account with a null employee link and audits its creation.
- `2a50122`, `09ed642`: correct financial invariant expectations for the stricter transition guard and allow normal employee termination.
- `f1b8df2`, `391de54`: remove employee self-service/punch permissions from GS and add regression assertions.
- `4236cd7`, `69e11bb`, `b806cb3`, `2461fb0`: enforce no employee/site identity for GS in DB and user APIs; correct password salt base64url encoding and constrain employee-link removal to GS conversion.
- `5cfadae`, `a34ff5e`: test user creation, role conversion, and DB rejection of any GS employee/site link.
- `690446c`: correct base64url encoder implementation used when creating new user passwords.
- `e01b640`: remove legacy employee-bound supervisor data from financial fixtures; use only user-to-employee assignments.
- `e6f0d9b`: use an explicit TypeScript import extension so the user-creation API can be imported in the D1 integration test.
- `ec39383`, `411d793`, `c3e7d11`: clarify and test the employee directory assignment-only scope, site filtering as a narrowing filter, and Node-resolvable module imports.
- `a34e6cf`, `cdc940a`, `01318a0`: rebind weekly-rest database authorization to the new assignment table and test assigned/unassigned employee requests.
- `261d8fe`: update the architecture guide to remove the former same-site/direct-employee supervisor model.

## CI observations
- Earlier CI attempts exposed and corrected a TypeScript brace error, a Miniflare test-lifecycle issue, and a financial fixture that had not been seeded with explicit assignments.
- The financial invariant test now uses assignment rows for the supervisor's employee scope.
- Full CI passed on commit `09ed642` (run `51682653225`), commit `e01b640` (run `51683143402`), and commit `a1ee383` (run `51683569574`): typecheck, payroll/authorization tests, D1 integration (including weekly-rest assignment tests), migrations, financial invariants, and session invariants.
- Later changes tightened GS account identity, updated test fixtures, and expanded user-creation coverage; CI was rerun after those commits. Use the newest run after the final commit as the release gate; earlier failed runs are historical and are not treated as passing evidence.
