# A rest day is cancelled, not deleted

**Decision.** `POST /rest-days/{id}/cancel` marks an effective-dated weekly rest row cancelled and
`POST /rest-days/{id}/restore` clears it. Every reader that resolves the effective schedule skips a
cancelled row, so the schedule in force before it takes over.

**Why.** Deleting the row would lose the fact that it ever existed and that ops decided to remove
it. Cancelling keeps the history, makes the change visible in the schedule the employee sees, and
can be undone without guessing what the row used to be.

**Money.** The payroll snapshot reads the effective schedule through one function
(`effectiveWeeklyRestSchedule`), and a cancelled row is not in it. Cancelling therefore changes what
the calculation sees, not just a flag. Both actions are refused once a month at or after the row's
effective date is calculated or closed — the database enforces that, not only the handler.

**Rejected.** Deleting the row (loses history, and 0062 already restricts deletion to rows nothing
depends on), and a soft flag that readers ignore (a cancel that changes no money is worse than no
cancel at all).
