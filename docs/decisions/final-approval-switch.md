# The final-approval switch: upsert, and seed every kind

## The problem

`final_approval_settings` holds one row per kind (`expenses`, `leave`, `attendance`, `extra_shifts`,
`worktime`, `site_move`). The route `POST /admin/final-approvals` ran `UPDATE ... WHERE kind=?` and
answered `404 NOT_FOUND` when nothing changed. `0078` seeded five kinds, but the staging database only
had three (`leave`, `site_move`, `worktime`), and `expenses` was not in `FINAL_KINDS` at all. The
result: three permission keys existed, were grantable, and were guarded by a switch nobody could turn
on. The key promised a feature the system could not deliver.

## Options

1. **Seed the missing rows and keep the `UPDATE`.** Fixes today's three kinds, breaks again the moment
   a kind is added without a migration that remembers to seed it.
2. **Upsert in the route only.** New kinds open immediately; an existing database keeps whatever rows
   it has, and a missing row is simply created on first use.
3. **Upsert plus a repair migration, plus a test that ties every `final.*` key to a kind.** Chosen.

## Decision

The route upserts (`INSERT ... ON CONFLICT(kind) DO UPDATE`), `final.expenses` is in `FINAL_KINDS`,
migration `0083` seeds all six kinds closed, and `tests/final-approval-settings.integration.test.mjs`
fails if a `final.*` permission key has no kind or a kind has no row. Every kind is opened and closed
through the route in that test.

A switch still ships **closed**: seeding creates the row, it does not open the feature.

## Consequences

- A new final-approval kind needs its key, its kind and its guard, and the test says so before a
  deployment does.
- The seed migration is idempotent (`INSERT OR IGNORE`), so it is safe on a database that already has
  some rows.
- `docs/transition-tests.md` lists the deduction gates, so the supervisor-stage edge is walked by the
  expense test rather than claimed by a document.
