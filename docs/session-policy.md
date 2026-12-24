# Session policy: one active session per device

A successful login replaces only the previously active session rows for the same approved device. Sessions belonging to other devices are unaffected.

The replacement, insertion of the new session, and audit events are committed in one D1 batch. Replaced session rows are retained with `revoked_at` set; they are not deleted.

## Verification scenarios

Run these against a disposable local D1 database before enabling the change in any shared environment:

1. Log in twice using the same user and device fingerprint. The second token must authenticate; the first token must fail `requireSession`.
2. Confirm exactly one row for that device has `revoked_at IS NULL`.
3. Confirm the earlier session row remains present with `revoked_at` set and has an `auth.session_replaced` audit event.
4. Log in from a second approved device. The first device's current session must remain valid; the second device must have its own current session.
5. Log out from one device. Only that device's current session is revoked.
6. Attempt concurrent logins for the same device. The final committed state must contain at most one active session for that device.
7. Confirm failed login attempts and pending/blocked devices do not revoke existing sessions.

This document is a verification checklist, not evidence that these scenarios have been executed. The repository's current package scripts only run TypeScript type-checking; runtime D1 integration tests remain a separate release gate.
