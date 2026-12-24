# Golden Shine Payroll Server

New backend: Cloudflare Workers + D1 + TypeScript.

The existing production backend remains untouched and authoritative during development. This repository is a development implementation, not approved for production use. It contains no live credentials.

## Current modules
- Identity: login, sessions, device approval and password changes.
- Authorization: role ceilings and subtractive user permission overrides.
- User administration: create/update accounts and revoke sessions.
- Organization directory: sites, jobs, employees, direct supervisor assignment.
- Weekly rest requests and ops-only decisions; no payroll effect yet.
- Financial foundation: immutable salary history and source-verified snapshots; employee expense requests with supervisor handoff and Ops decisions; penalty source records; Ops-managed immutable penalty rule versions; supervisor penalty proposals with idempotent source+ledger creation; monthly cap enforcement and append-only audit. Other financial routes remain disabled.
- Employee directory: permission-gated reads with general-supervisor site isolation.

## Migrations
Apply in numeric order to a disposable local D1 database first:
1. `0001_security_foundation.sql`
2. `0002_identity_rate_limit.sql`
3. `0003_user_permissions.sql`
4. `0004_organization_employees.sql`
5. `0005_organization_invariants.sql`
6. `0006_supervisor_site_scope.sql`
7. `0007_supervisor_employee_link.sql`
8. `0008_attendance_foundation.sql`
9. `0009_weekly_rest_workflow.sql`
10. `0010_weekly_rest_invariants.sql`
11. `0011_financial_controls_foundation.sql`
12. `0012_financial_approval_audit.sql`
13. `0013_employee_supervisor_review_required.sql`
14. `0014_employee_salary_history.sql`
15. `0015_payroll_snapshot_write_guard.sql`
16. `0016_payroll_period_audit.sql`
17. `0017_expense_request_sources.sql`
18. `0018_ops_visibility_and_supervisor_handoff.sql`
19. `0019_penalty_rule_sources.sql`
20. `0020_payroll_snapshot_salary_source_guard.sql`
21. `0021_salary_history_closed_period_guard.sql`
22. `0022_salary_history_first_effective_date_guard.sql`
23. `0023_employee_hire_date_integrity.sql`
23. `0023_employee_hire_date_integrity.sql`

Do not apply migrations to a remote or production database without separate explicit approval.

## Local checks
- `npm install`
- `npm run typecheck`

CI runs TypeScript typechecking and the migration/financial-invariant suite against local SQLite. This is not a live D1 validation; D1 atomicity, concurrency, and payroll parity tests remain pending.

## API outline
- `GET /employees`, `GET /sites`, `GET /jobs`
- `POST /admin/employees`, `POST /admin/employees/update`
- `POST /admin/sites`, `POST /admin/sites/update`
- `POST /admin/jobs`, `POST /admin/jobs/update`
- `GET/POST /admin/users`, `POST /admin/users/update`
- `GET /shifts`, `POST /admin/shifts`, `POST /admin/shifts/update`, `POST /admin/shift-assignments`
- `POST /admin/sites/geofence`
- `POST /attendance/punch`, `GET /attendance/me`, `GET /attendance/team`, `POST /attendance/review`
- `POST /leave/weekly-rest`, `GET /leave/mine`, `GET /leave/team`, `POST /leave/weekly-rest/review`

All business routes must continue to enforce both permission and row/site scope on the server.

## Layout
- docs/: architecture, security baseline and financial API contract
- migrations/: local-first D1 schema
- src/: Worker modules
- tests/: release gates

No remote Cloudflare resources have been created or changed, and no Worker has been deployed.
