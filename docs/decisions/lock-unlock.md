# Unlocking releases a dead lock only

**Decision.** `POST /admin/locks/unlock` releases a payroll calculation lock only when its lease
has already run out. A lock that is still live is refused with `409 LOCK_ACTIVE`.

**Why.** The lock exists to stop the same employee being calculated twice in the same month. A
live lease means a calculation is still running; releasing it would let a second calculation start
and the employee could be paid twice. A lease that has run out is exactly the crashed-worker case
the endpoint is for.

**Rejected.** A force option that releases any lock (it hands the double-pay defect to whoever is
in a hurry), and clearing the row by deleting it (the triggers forbid it and the history would be
lost).

**Cost.** A worker that hangs but keeps its lease alive blocks recalculation until the lease runs
out. That is the intended trade: wait, do not pay twice.

**Audit.** The lock triggers keep the original actor on the row, so the release writes a second
`payroll.lock_released` row with the user who actually released it. Two rows, one honest record.
