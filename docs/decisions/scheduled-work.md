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
- `contract_end_alerts`: the GM, the deputy and ops hear about a site's contract 30, 20 and 10 days
  before it ends.
- `punch_reminders`: an employee hears once per shift if his shift has started and he has not
  punched.

**What the jobs deliberately do not do.** They never change a day's status, and they never write a
money figure. Converting a day to an absence, deciding a review, or charging lateness stays in the
review and payroll paths, where a person or the engine is accountable for it. A cron that silently
turned a day into an absence would be a money change nobody asked for.

**Seven hours, measured from the check-in, in both paths.** The spec says the check-out is seven
hours "from the shift start" (attendance-payroll.md, 16 Dec); the review path has always computed it
from the check-in. Both readings agree for anyone who punches on time, and differ only for a late
arrival: a worker who punches an hour late is credited seven hours either way under the check-in
reading, and one hour less under the shift-start reading. The check-in reading is the more generous
one for the worker, so it stays, and the cron follows the review path so there are not two rules in
one system. Changing it is a one-line change in both places if the user ever wants the stricter one.

**The contract is the site's, not the employee's.** The spec says it twice: a site may have an
optional contract with a start date and a duration in months, with the end date computed
(new-server.md, Sites, Dec 21), and the alert is about that contract running out (sites-materials.md).
Nothing in the spec gives an employee a contract date of his own, so there is one concept and it
lives on `sites`. The end date is computed when the site is saved, with the day clamped to the last
day of a short month, and the alert names the site and its code: the site is the client work the
contract covers, and there is no separate client record in the schema. Only active sites alert, since
a closed site has had its machines returned and its contract settled.

**Notifications, not state.** `contract_end_alerts` (30, 20 and 10 days before the site's
`contract_end_date`, to the GM, the deputy and ops) and `punch_reminders` (once per shift, to the employee, when the shift
has started and nothing has been punched) only write a notification row. Neither changes a status,
neither writes money, and both are idempotent through `scheduled_notifications`, where a job claims
its `(job, dedupe_key)` before it sends and a lost claim means the send is skipped.

**Who a punch reminder can reach.** It goes to the employee's own login (`users.employee_id`). An
employee who has a shift assignment but no user account gets no reminder, because there is no
inbox, no device and no notification row that belongs to him. Sending it to a supervisor instead was
considered and rejected: it invents a behaviour nobody asked for, and it would tell the supervisor
about a worker's attendance through a channel meant for the worker.

**Not built, and held on purpose.** Turning an open day into an absence after the shift window
closes is still not here. It is the one remaining scheduled item that touches money, and the user's
answer on whether it should convert at all is still open; nothing about it is guessed in the
meantime.
