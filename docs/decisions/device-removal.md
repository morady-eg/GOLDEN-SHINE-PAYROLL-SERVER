# The employee removing his own device

## The problem

The device screen lets an employee remove a device he no longer uses. The obvious implementation — set
the row to `blocked` or delete it — is refused by the database: `trg_device_decision_guard`
(`0060`) accepts only a status change decided by an active `ops_manager`, and a self-removal is
neither an approval nor a block. `trg_device_initial_state` also refuses an `approved` device whose
`approved_by`/`approved_at` are cleared, so a removed device cannot be reset to `pending` either.

## Options

1. **Weaken the guard** so an employee may block his own device. Rejected: the guard exists so that no
   account can lock itself out or fake a decision, and it is a money-adjacent security rule.
2. **Delete the row.** Rejected: sessions and push tokens reference it, and the decision history is
   audit evidence.
3. **A removal record of its own.** Chosen.

## Decision

`device_removals(device_id, user_id, removed_by_user_id, removed_at)` marks the removal. The devices
row keeps the decision ops made, every session on that device is revoked in the same batch, and the
list reports `removed`. The current device cannot be removed (`409 CURRENT_DEVICE`): that would lock
the employee out of his own account. A login from a removed fingerprint answers `409 DEVICE_REMOVED`;
the reinstalled app registers a new fingerprint, which waits for approval like any other new device.

## Consequences

- Nothing about the device decision guard changes, so the security rule that produced it stays.
- A removed device is finished for that fingerprint; the app must register a new one.
- `docs/review/06-employee-app-api.md` carries the route shapes the app builds against.
