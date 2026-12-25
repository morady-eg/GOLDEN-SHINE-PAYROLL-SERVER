# Ops may correct a reviewed attendance day

**Decision.** `POST /attendance/{id}/edit` can change a day that was already accepted or rejected,
but only for `ops_manager`, and only while the month is open with no calculation for that employee.
Migration `0068` replaces the 0054 freeze with that narrower rule.

**Why.** A wrong punch accepted by mistake is exactly what ops needs to fix. Refusing it forever
pushes the correction into a salary adjustment, where it is harder to trace and lands outside the
attendance record it belongs to. The freeze that matters for money is not "reviewed", it is
"calculated": after the calculation exists nobody edits attendance.

**Rejected.** Leaving reviewed rows frozen forever (pushes corrections into salary adjustments),
and letting the supervisor who made the decision undo it (the same person judging his own call, and
the spec gives the general supervisor no power over a decided day).

**What the database still enforces.** The identity of the row never changes (employee, date, shift,
site, creation time), a month that is not open or that has a calculation refuses the update, and a
reviewed row only changes as a fresh decision or a fresh un-review — never as a silent mutation.

**Audit.** Every edit writes `attendance.edited` with the previous row, including its reviewed
state, plus `was_reviewed`, `decided_by_ops` and `unreviewed`, so a correction that flips the day
back to review says so.

**Order of the refusals.** The route checks the `attendance.edit` permission first, then the role,
and only then the reviewed-row rule. A general supervisor whose role or overrides carry
`attendance.edit` therefore passes the first two checks and is refused by the reviewed-row rule with
`403 REVIEWED_ROW_OPS_ONLY`; a supervisor without that permission is refused earlier with
`403 FORBIDDEN`. Both end in a refusal, and the ordering is written down here so nobody assumes the
deeper rule is the one that stopped him.

**What is covered, and how.** The refusal for a calculated or closed month is proven with a period
created directly as closed, not by driving the full close cycle: that cycle (roster, snapshots,
calculation, final pay, approval, close) has its own end-to-end test in
`tests/d1-final-pay.integration.test.mjs`, and duplicating it here would test the close flow rather
than this guard.
