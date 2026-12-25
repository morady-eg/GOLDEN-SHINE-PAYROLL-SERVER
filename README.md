# Golden Shine Payroll Server

Cloudflare Workers + D1 + TypeScript implementation of the Golden Shine payroll backend.

**Safety status:** isolated staging only. The existing production backend remains authoritative. A dedicated remote staging D1 database (`golden-shine-payroll-staging-20261224`) and a separate staging Worker are provisioned and deployed; the Worker is bound only to that staging database. Production D1 and production Workers have not been changed. The staging database currently contains no test users, employees, payroll periods, or financial records. The open pull request must not be merged or deployed to production until remote end-to-end validation and release review are complete.

## Documentation

- [`docs/CHANGELOG.md`](docs/CHANGELOG.md) — what each slice changed, why, its migration and its head commit.
- [`docs/api-errors.md`](docs/api-errors.md) — the one rule for error codes: what each HTTP status means, every code in the server with its status, and the conflicts that were split.
- [`docs/review/`](docs/review/) — مراجعة السيرفر مع محمد، جزء بجزء: اللي خلص، اللي ناقص، والمشاكل، بمراجع كود.
- [`docs/migration-rules-diff.md`](docs/migration-rules-diff.md) — production's attendance rules, penalty catalogue, 57 permission keys and shifts against the code here, and what each difference costs.
- [`docs/migration-rehearsal.md`](docs/migration-rehearsal.md) — how production data would move from the live Worker on D1 into this server: what is known, the read-only queries that size it, the rehearsal, and the checks that would fail loudly. Plan only; nothing has been run against production.
- [`docs/endpoints.md`](docs/endpoints.md) — every route, who may call it, what it reads and what it refuses, generated from the router and the handlers. Regenerate with `node scripts/endpoints.mjs > docs/endpoints.md`; `tests/endpoints-doc.test.mjs` fails when the file and the code disagree. The prose that a table cannot carry (the two router gates, and codes that look alike but are not) lives in [`docs/endpoints.notes.md`](docs/endpoints.notes.md).
- [`docs/transition-tests.md`](docs/transition-tests.md) — كل ترجر بيحكم على انتقال حالة، والاختبار اللي بيمشّي الانتقال من الهاندلر.
- [`docs/role-triggers.md`](docs/role-triggers.md) — كل ترجر في قاعدة البيانات بيفرض دور، مولّد من الميجريشنات: اللي اتحوّل لمفتاح واللي لسه.
- [`docs/permissions-map.md`](docs/permissions-map.md) — خريطة مولّدة من الكود: كل مفتاح صلاحية وكل مسار بيسأل عنه، والمفاتيح المحجوزة. regenerate with `node scripts/permission-map.mjs > docs/permissions-map.md`; `tests/permission-map.test.mjs` fails when a key guards nothing or a handler checks the role as well as the key.
- [`docs/decisions/`](docs/decisions/) — the decisions that shaped the code, with the alternatives that were rejected.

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

CI runs TypeScript checks, Node unit tests, local Miniflare D1 runtime tests, and SQLite migration/financial-invariant tests. The D1 runtime tests currently use focused test schemas and selected migrations; they do not prove that the entire production migration chain and deployed Worker operate correctly against the remote staging database. The staging Worker health endpoint has returned HTTP 200, and its deployed D1 binding has been verified to point only to the isolated staging database. The staging database schema has been provisioned, but the end-to-end payroll workflow has not yet been exercised with authenticated synthetic users and employees. Remote transactional rollback under failure, real concurrent duplicate requests against the remote staging D1, and end-to-end payroll parity remain release blockers.

## Repository layout

- `docs/`: architecture, security baseline and financial API contract.
- `migrations/`: local-first D1 schema and invariants.
- `src/`: Worker handlers and payroll logic.
- `tests/`: unit tests and SQLite financial invariants.

An isolated staging Worker and staging D1 database are deployed for validation. No production deployment or production Cloudflare resource changes are part of this work.
