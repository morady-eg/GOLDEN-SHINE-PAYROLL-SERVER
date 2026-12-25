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
- Expire stale authentication rate-limit rows; retain active IP windows and do not clear IP counters on a successful username login.
- Handle CORS preflight before authentication; allow only configured origins when an allowlist is supplied, and never enable credentialed wildcard CORS.
- Every unhandled Worker exception must have a request-correlated diagnostic log that excludes tokens, credentials, national IDs and employee records.
- General-supervisor self-action checks use a separate employee-identity mapping, not site association or a nullable `users.employee_id`; D1 triggers enforce the same rule as route handlers.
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

## Role and account administration
- ops_manager receives every permission in the current server permission catalog. This does not bypass financial invariants, self-approval prevention, closed-period locks, or mandatory audit.
- Current user-level overrides are subtractive only. A stored "grant" cannot elevate a user beyond the role ceiling; explicit role-matrix changes require a code-reviewed server change.
- New accounts are created active with must_change_password=1. The initial password is hashed with a unique random salt and is never returned by the API.
- Role/status changes rotate token_version and revoke all sessions. An operator cannot change their own account through the user update route.
- One login account per employee_id is enforced by a partial unique index.
- The permission catalog is a role matrix foundation; each business endpoint must still enforce its required permission and data scope before being exposed.
