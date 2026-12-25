# The employee sees his own money, straight from the engine's rows

**Decision.** `GET /me/payslip/{month}` and `GET /me/money` read the rows the payroll engine wrote
and return them formatted. No arithmetic happens in the endpoint beyond summing stored earnings and
applied deductions, and the app does none at all: every amount arrives as
`{piasters, amount, currency, unit}` with `currency: "EGP"` and `unit: "piaster"`.

**Honest states, not estimates.** A month that is not calculated answers
`state: "not_calculated"` with zeros and no net pay, and a month that is calculated but not approved
answers `state: "calculated"` with `approved: false` and `net_pay: null`. The app labels the month;
the server never invents a figure.

**Own rows only.** The route takes no employee id from the caller. A request that names another
employee is refused with `403`, never `404`, so the route cannot be used to probe for ids.

**One truth.** The payslip and the ops report read the same tables. A test asserts that the two
report identical payable days, absence days and base pay for the same employee and month; if either
side ever starts computing its own version, that test fails.

**Readable months later.** Once a final-pay snapshot exists, the payslip is read from it, so a
salary change afterwards does not rewrite an old month. The stored base salary on the month's
`payroll_period_employees` row is what the payslip shows, not the employee's current salary.

**Not covered by a test.** The finalized-state path is the same read against
`payroll_final_pay_snapshots`; fixturing that row needs the full reconciliation payload the 0035
guard demands, and the close cycle that produces it end to end already has its own test in
`tests/d1-final-pay.integration.test.mjs`.
