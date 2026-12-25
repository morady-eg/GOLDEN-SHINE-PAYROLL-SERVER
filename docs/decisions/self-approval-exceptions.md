# The two self-approval exceptions, and why there are exactly two

Self-approval is refused everywhere in this server: money, requests, permissions, attendance review,
leave. Two cases cannot work that way, and both are narrow, named and audited.

## 1. Ops approves his own device

Without it, the account that runs the company locks itself out the day the phone changes: a new phone
is a pending device, approving it needs `devices.manage`, and the only holder of that permission is the
account that is locked out. No other account can open it.

- Allowed only for `ops_manager` and only for `approve`. Blocking his own device stays refused.
- Audited as `self_device_approved` with the reason, never as an ordinary `device.approve`.
- A device is not a money decision and not an organisational one; the password is still required to
  sign in, so the exposure is one device the account already holds.

## 2. The employee withdraws his own expense

The actor guard refused any decision by the row's creator, which is exactly who an employee is. So an
employee could not cancel a request he had just filed — the one action that should always be his.

- Allowed only for `pending_supervisor -> cancelled` and only for the creator.
- The creator clause and the employee-link clause carry the withdrawal exception; every other
  self-approval rule is copied unchanged from the live definition.
- A withdrawal is not an approval: it needs a reason, it is written to the ledger as `cancelled` with
  `last_actor_user_id` set, and the money never becomes payable.

## What stays refused

Everything else: approving a deduction, an attendance day, a leave request, a device that is not the
actor's, a permission grant, a payroll period. The two exceptions are the whole list, and each has a
test that also proves the neighbouring self-approval is still refused.
