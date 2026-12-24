# General supervisor scope: site-independent assignment model

Date: 2026-12-25
Status: design and impact inventory; implementation NOT complete.

## Confirmed business rule
A `general_supervisor` account is not attached to a work site. Its visibility and administrative review scope comes only from explicit employee assignments. Assigned employees may belong to different sites. The role remains non-financial; Ops retains final financial authority.

## Current implementation findings
The current schema and routes encode the opposite model:
- `employees.site_id` is required and migration `0006_supervisor_site_scope.sql` enforces same-site supervisor/report relationships.
- Migration `0007_supervisor_employee_link.sql` requires every general supervisor user to have an active `users.employee_id`.
- `src/users.ts` rejects creating a general supervisor with a null employee link.
- `src/organization.ts` validates supervisor assignment by employee record and same site.
- `src/attendance.ts`, `src/expenses.ts`, `src/weekly-rest.ts`, `src/extra-shifts.ts`, `src/penalties.ts`, and `src/employees.ts` derive supervisor scope from `actor.employeeId` / `employees.supervisor_employee_id`, with same-site predicates in several routes.
- Site listing currently derives a supervisor's site from their linked employee.

## Required target model
Introduce an explicit mapping table keyed by `supervisor_user_id` and `employee_id` (many employees per supervisor; a supervisor may cover employees across sites). The supervisor user has no employee/site foreign identity requirement. Backfill existing assignments from `employees.supervisor_employee_id` before retiring legacy same-site behavior.

All scope checks must use the authenticated supervisor user ID and an EXISTS check against the assignment table. The mapping must be checked in SQL at the point of each read/write, not trusted from client-supplied employee IDs.

## Required route migration
Update and test:
1. User creation/update and DB identity triggers: allow GS with no employee link; reject attaching a site/employee identity as a prerequisite.
2. Employee assignment management: Ops-only assignment and removal; validate active GS account and active employee; audit before/after and actor/request ID.
3. Employee directory, attendance list/review, expense list/handoff, weekly-rest requests, extra shifts, penalties: use assignment-table scope, no site predicate.
4. Site listing: do not infer or assign a site to GS. Any site filter must be explicit and must not expand scope.
5. Self-approval: retain user-ID and employee-ID self-approval guards where relevant; no supervisor can approve their own employee record or financial decision.
6. Permissions: GS remains administrative only; no financial approval, salary, payroll close, or attachment access.
7. Audit: assignment create/remove, account role/active changes, and all related mutations must record actor, role, timestamp, target, before/after, and request ID.

## Required regression tests
- GS with `employee_id=NULL` can be created and authenticated.
- One GS can be assigned employees in two different sites.
- GS sees/reviews only explicitly assigned employees, across sites.
- GS cannot see unassigned employees, including same-site employees.
- Removing an assignment immediately removes access to all scoped endpoints.
- Inactive GS or inactive employee cannot be assigned / does not retain access.
- Client-supplied employee IDs cannot bypass assignment checks.
- GS cannot access financial decisions or protected attachments.
- Ops can manage assignments; lower roles cannot.
- Existing employee-supervisor links are migrated without losing assignments.
- All tests run against the complete migration chain and D1 runtime.

## Change and release log
- 2026-12-25: reviewed current migrations and route references; recorded the mismatch and target design.
- No production code, database, deployment, or main-branch changes made as part of this design note.
- Implementation remains pending. Do not mark this item complete or deploy until the route migration and regression suite pass.
