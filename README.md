# Golden Shine Payroll Server

Cloudflare Workers + D1 + TypeScript implementation of the Golden Shine payroll backend.

**Safety status:** isolated staging only. The existing production backend remains authoritative. A dedicated remote staging D1 database (`golden-shine-payroll-staging-20261224`) and a separate staging Worker are provisioned and deployed; the Worker is bound only to that staging database. Production D1 and production Workers have not been changed. The staging database contains one bootstrap user and existing session history; it currently contains no employees, payroll periods, or financial records. The proposed implementation remains staging-only until remote end-to-end validation and release review are complete.

## Current implementation

- Identity, session security, role ceilings and subtractive permission overrides.
- Employee, site, job, shift and attendance workflows.
- Weekly-rest requests and effective-dated employee rest schedules.
- Frozen monthly payroll roster and immutable salary/day-pay calculations.
- Monthly lateness reservation: 15-minute company grace; once exceeded, all actual minutes are chargeable; monthly amount is rounded once using integer-piastre arithmetic.
- Source-backed expense and penalty ledgers with supervisor handoff, Ops financial decisions and audit.
- Immutable extra-shift price versions and bonus earnings.
- Immutable final-net-pay snapshots with database source reconciliation and deduction priority: penalties, lateness, expenses. Combined deductions are capped at the frozen full monthly salary and gross earned entitlement. Uncollected deductions do not become debt or carry forward.
- Closing a payroll period is the final system action for that month. The system does not record, confirm, or track later employee payment or receipt; those arrangements are outside the payroll system.
- Guarded payroll-period close API. Database triggers remain the final authority for roster, calculation, lateness, deduction and final-pay completeness.

## Payroll API

- `POST /admin/payroll-periods` — create a month.
- `POST /admin/payroll-periods/roster`, `GET /admin/payroll-periods/roster` — freeze/read the eligible employee roster.
- `POST /admin/payroll-periods/snapshots` — create salary snapshots.
- `POST /admin/payroll-periods/calculate` — calculate immutable payable days/base pay and lateness reservation.
- `POST /admin/payroll-periods/final-pay` — create immutable final-pay snapshots.
- `GET /admin/payroll-periods/reconciliation` — read reconciliation and blockers.
- `POST /admin/payroll-periods/approve` — Deputy Accounts approves the completed payroll after reviewing the close report.
- `POST /admin/payroll-periods/close` — Ops Manager closes a month only after a distinct Deputy Accounts approval and all database close guards pass.

Cash/bank handover and employee receipt are entirely outside this system. After Ops closes the payroll period, the system performs no payment, disbursement, receipt, or post-close follow-up recording.

## Migrations

Apply migrations `0001` through `0043` in numeric order to a disposable local D1 database first. The full-chain CI test verifies that all migrations apply to a clean local Miniflare D1 database; it does not apply migrations to any remote Cloudflare database. Do not apply them to remote or production D1 without separate explicit approval.

## Validation

- `npm run typecheck`
- `npm run test:payroll-days`
- `bash tests/financial-invariants.sh`
- `npm run test:d1` (local Miniflare D1 runtime tests; no remote database)

CI runs TypeScript checks, payroll/authorization/identity Node unit tests, local Miniflare D1 runtime tests, and SQLite migration/financial-invariant tests. The D1 runtime tests currently use focused test schemas and selected migrations; they do not prove that the entire production migration chain and deployed Worker operate correctly against the remote staging database. The staging Worker health endpoint has returned HTTP 200, and its deployed D1 binding has been verified to point only to the isolated staging database. The staging database schema has been provisioned, but the end-to-end payroll workflow has not yet been exercised with authenticated synthetic users and employees. Remote transactional rollback under failure, real concurrent duplicate requests against the remote staging D1, and end-to-end payroll parity remain release blockers.

## Repository layout

- `docs/`: architecture, security baseline and financial API contract.
- `migrations/`: local-first D1 schema and invariants.
- `src/`: Worker handlers and payroll logic.
- `tests/`: unit tests and SQLite financial invariants.

An isolated staging Worker and staging D1 database are deployed for validation. No production deployment or production Cloudflare resource changes are part of this work.


## Month-end approval workflow

1. Ops Manager completes the frozen roster, daily calculations, deduction decisions, lateness reservations, and final-pay snapshots.
2. Deputy Accounts reviews the payroll period and close report, then approves it through `POST /admin/payroll-periods/approve`.
3. The approval is audited and immutable. Payroll sources are frozen after approval.
4. Ops Manager alone closes the month through `POST /admin/payroll-periods/close`. The database rejects a close without a distinct active Deputy Accounts approver.
5. After close, payroll records remain immutable. Payment and receipt handling remain outside this system.

Deputy Accounts has payroll review, close-report, and approval permissions; it cannot calculate payroll, decide expenses, or perform the final close. The approval API does not reveal approver identity in payroll listing/report responses.

## Employee payslips

`GET /me/payroll` returns only the authenticated employee's own closed-period payslips. It never exposes open payroll periods, approver identities, or internal source UUIDs.
