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
- Manual full-payroll disbursement recording: Ops confirms the handover after it happens; the amount is taken from the immutable final-pay snapshot; one record per employee/month; immutable and audited.
- Guarded payroll-period close API. Database triggers remain the final authority for roster, calculation, lateness, deduction and final-pay completeness.

## Payroll API

- `POST /admin/payroll-periods` — create a month.
- `POST /admin/payroll-periods/roster`, `GET /admin/payroll-periods/roster` — freeze/read the eligible employee roster.
- `POST /admin/payroll-periods/snapshots` — create salary snapshots.
- `POST /admin/payroll-periods/calculate` — calculate immutable payable days/base pay and lateness reservation.
- `POST /admin/payroll-periods/final-pay` — create immutable final-pay snapshots.
- `GET /admin/payroll-periods/reconciliation` — read reconciliation and blockers.
- `POST /admin/payroll-periods/disbursements` — record Ops-confirmed manual full payment; requires `final_pay_snapshot_id`, `idempotency_key`, and `confirm_received: true`.
- `GET /admin/payroll-periods/disbursements` — read recorded manual disbursements.
- `POST /admin/payroll-periods/close` — close a month only if all database close guards pass.

Actual cash/bank handover occurs outside the Worker. The system records Ops confirmation; it cannot independently verify that the employee physically received the money.

## Migrations

Apply migrations `0001` through `0036` in numeric order to a disposable local D1 database first. Do not apply them to remote or production D1 without separate explicit approval.

## Validation

- `npm run typecheck`
- `npm run test:payroll-days`
- `bash tests/financial-invariants.sh`

CI runs TypeScript checks, Node unit tests, and SQLite migration/financial-invariant tests. These tests are not a substitute for actual D1 integration/concurrency tests. D1 batch rollback, real concurrent duplicate requests, Worker-to-D1 behavior and end-to-end payroll parity remain release blockers.

## Repository layout

- `docs/`: architecture, security baseline and financial API contract.
- `migrations/`: local-first D1 schema and invariants.
- `src/`: Worker handlers and payroll logic.
- `tests/`: unit tests and SQLite financial invariants.

No production deployment or remote Cloudflare resource changes are part of this development work.
