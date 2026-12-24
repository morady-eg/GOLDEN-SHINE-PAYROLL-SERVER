# Session policy: one active session per device

A successful login replaces only the previously active session rows for the same approved device. Sessions belonging to other devices are unaffected.

The replacement, insertion of the new session, and audit events are committed in one D1 batch. Cloudflare documents that a D1 batch executes its statements in order in one SQLite transaction; D1 databases also process queries one at a time. This serializes the login batches for a given database. The application-level SQL test is still not a concurrent Worker integration test.

A partial unique index, `idx_sessions_one_active_per_device`, independently enforces at most one row with `revoked_at IS NULL` per device. This protects the invariant if a future code path inserts sessions without following the login flow.

## Migration preflight

Migration `0041_one_active_session_per_device.sql` deliberately fails if existing data already contains multiple active sessions for one device; it does not silently revoke sessions. Before applying it to an existing database, run:

```sql
SELECT device_id, COUNT(*) AS active_sessions
FROM sessions
WHERE revoked_at IS NULL
GROUP BY device_id
HAVING COUNT(*) > 1;
```

Reconcile any returned rows through an explicitly reviewed operational process, preserving session history and audit records, then apply the migration. Do not bypass the unique-index failure.

## Verification scenarios

Run these against a disposable local D1 database before enabling the change in any shared environment:

1. Log in twice using the same user and device fingerprint. The second token must authenticate; the first token must fail `requireSession`.
2. Confirm exactly one row for that device has `revoked_at IS NULL`.
3. Confirm the earlier session row remains present with `revoked_at` set and has an `auth.session_replaced` audit event.
4. Log in from a second approved device. The first device's current session must remain valid; the second device must have its own current session.
5. Log out from one device. Only that device's current session is revoked.
6. Confirm the database rejects a direct attempt to insert a second active session for the same device.
7. Attempt concurrent logins for the same device. The final committed state must contain at most one active session for that device.
8. Confirm failed login attempts and pending/blocked devices do not revoke existing sessions.

The shell tests verify SQLite schema and SQL invariants, not end-to-end Worker authentication or true concurrent HTTP requests. A Worker-runtime integration test remains a separate release gate.
