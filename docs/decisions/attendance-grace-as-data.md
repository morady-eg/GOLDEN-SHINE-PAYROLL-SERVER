# Grace is data, not a constant

**Decision.** The grace minutes are rows in `attendance_grace_settings`, effective-dated, with a
global rule and per-site rules. The rule in force for a day is the newest row per scope whose
`effective_from` has arrived.

**Why.** The spec says ops alone edits grace, for one site, a chosen group of sites, or all, and
that a change must not rewrite days that were already recorded. Effective dates give that: a new
row changes today forward, the stored snapshot on each attendance row keeps the old days as they
were decided.

**Rejected.** A constant (no per-site rule, and changing it would silently rewrite history) and a
single editable row (no history of who changed what, when).
