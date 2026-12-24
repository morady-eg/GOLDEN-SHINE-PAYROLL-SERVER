# Security baseline

- Default deny; permission AND data scope are checked on every request.
- Never trust client-supplied role, employee ID, site ID or scope.
- Permission overrides cannot exceed role authority; no self-approval.
- General supervisor has no financial authority or attachment access.
- GM and deputy_accounts never receive approver identity fields.
- Internal service helpers are not public routes.
- Use a modern password KDF with unique salts. Never derive temporary passwords from national IDs; enforce password change.
- Password recovery must not clear a device block. Rotate sessions after resets and security-sensitive changes.
- Authentication rate limits fail closed.
- Parameterized SQL only; validate identifiers/enums; store money as integer piastres.
- Never log credentials, tokens, national IDs or full employee records.
- Financial approval, application, idempotency and audit must be atomic where possible; otherwise use a durable outbox/reconciliation mechanism and fail closed.
- Release gate: IDOR, role tampering, self-approval, concurrency, deduction cap, carryover, closed period, audit failure and device recovery tests.


## Identity implementation notes
- Device fingerprint is an app-provided identifier, not proof of device integrity; do not treat it as resistant to spoofing. Add platform attestation before production rollout.
- Device approval, blocking and unblocking are ops_manager-only; every decision revokes existing sessions for that device and writes an audit event in the same D1 batch.
- Password changes require the current password, enforce a minimum policy, rotate token_version, revoke all sessions and audit the change.
- A forced password change blocks administrative routes until the password is changed.
- Bootstrap the first ops_manager through a controlled, one-time local/secure administrative procedure; never expose a public first-admin setup endpoint.
