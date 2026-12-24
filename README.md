# Golden Shine Payroll Server

Cloudflare Workers + D1 + TypeScript implementation of the Golden Shine payroll backend.

**Safety status:** development only. The existing production backend remains authoritative. No remote D1 database or Worker has been changed or deployed. The open pull request must not be merged or deployed until the outstanding D1 integration/concurrency validation and release review are complete.

## Current implementation

- Identity, session security, role ceilings and subtractive permission overrides.
- Employee, site, job, shift and attendance workflows.
- Weekly-rest requests and effective-dated employee rest schedules.
- Frozen monthly payroll roster and immutable salary/day-pay calculations.
- Monthly lateness reservation: 15-minute company grace; once exceeded, all actual minutes are chargeable; monthly amount is rounded once using integer-piastre arithmetic.
- Source-backed expense and penalty ledgers with supervisor handoff, Ops financial decisions and audit.
- Immutable extra-shift price versions and bonus earnings.
- Immutable final-net-pay snapshots with database source reconciliation and deduction priority: penalties, lateness, expenses. Uncollected deductions do not become debt or carry forward.
- Closing a payroll period is the final system action for that month. The system does not record, confirm, or track later employee payment or receipt; those arrangements are outside the payroll system.
- Guarded payroll-period close API. Database triggers remain the final authority for roster, calculation, lateness, deduction and final-pay completeness.

## Payroll API

- `POST /admin/payroll-periods` — create a month.
- `POST /admin/payroll-periods/roster`, `GET /admin/payroll-periods/roster` — freeze/read the eligible employee roster.
- `POST /admin/payroll-periods/snapshots` — create salary snapshots.
- `POST /admin/payroll-periods/calculate` — calculate immutable payable days/base pay and lateness reservation.
- `POST /admin/payroll-periods/final-pay` — create immutable final-pay snapshots.
- `GET /admin/payroll-periods/reconciliation` — read reconciliation and blockers.
- `POST /admin/payroll-periods/close` — close a month only if all database close guards pass.

Cash/bank handover and employee receipt are entirely outside this system. After Ops closes the payroll period, the system performs no payment, disbursement, receipt, or post-close follow-up recording.

## Migrations

Apply migrations `0001` through `0040` in numeric order to a disposable local D1 database first. The full-chain CI test verifies that all migrations apply to a clean local Miniflare D1 database; it does not apply migrations to any remote Cloudflare database. Do not apply them to remote or production D1 without separate explicit approval.

## Validation

- `npm run typecheck`
- `npm run test:payroll-days`
- `bash tests/financial-invariants.sh`
- `npm run test:d1` (local Miniflare D1 runtime tests; no remote database)

CI runs TypeScript checks, Node unit tests, local Miniflare D1 runtime tests, and SQLite migration/financial-invariant tests. The D1 runtime tests currently use focused test schemas and selected migrations; they do not prove that the entire production migration chain and deployed Worker operate correctly against a separately provisioned Cloudflare D1 database. Remote staging validation, full-schema D1 migration execution, D1 batch rollback under failure, real concurrent duplicate requests, Worker-to-D1 binding verification and end-to-end payroll parity remain release blockers.

## Repository layout

- `docs/`: architecture, security baseline and financial API contract.
- `migrations/`: local-first D1 schema and invariants.
- `src/`: Worker handlers and payroll logic.
- `tests/`: unit tests and SQLite financial invariants.

No production deployment or remote Cloudflare resource changes are part of this development work.
