# Scheduled work is idempotent, and it does not decide money

**Decision.** The Worker has a cron trigger (`*/15 * * * *` in `wrangler.toml`) and a `scheduled()`
handler that runs `runScheduled()` in `src/scheduled.ts`. Jobs are independent: one throwing is
logged and the rest still run, and every job returns what it changed.

**Idempotent by construction.** The cron fires on a timer and may be retried, so each job only
touches rows that still need it: the check-out job filters `clock_out_at IS NULL` and its UPDATE
repeats that condition, and the pruning jobs delete only rows already past their window. Running the
whole set twice changes nothing the second time, and a test asserts that.

**What the jobs do today.**
- `auto_checkout`: a day still `in_progress` with a check-out missing gets one written seven hours
  after its check-in. This is the spec's "one punch is enough, the check-out is automatic"
  (attendance-payroll.md, 16 Dec).
- `prune_password_reset_codes` and `prune_rate_limits`: rows a day past their window are removed.

**What the jobs deliberately do not do.** They never change a day's status, and they never write a
money figure. Converting a day to an absence, deciding a review, or charging lateness stays in the
review and payroll paths, where a person or the engine is accountable for it. A cron that silently
turned a day into an absence would be a money change nobody asked for.

**Open point.** The spec says seven hours "from the shift start"; the existing review path computes
the automatic check-out as seven hours from the check-in. The cron follows the review path so there
are not two rules in one system. Which one wins is the user's call; changing it is a one-line change
in both places.

**Not built yet, and listed as such.** The remaining scheduled items from the gaps list — turning a
day into an absence after the shift window closes, the 30/20/10-day contract renewal alert, and the
punch reminder — are not here. Each one needs a decision about who it notifies and what it is
allowed to write, and the absence one touches money.
