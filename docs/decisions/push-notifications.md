# Push is a channel for the notification feed

**Decision.** `POST /push/register` and `POST /push/unregister` keep one row per device in
`push_tokens` (migration `0070`), and delivery goes through Firebase Cloud Messaging HTTP v1 using
the service account bound as the `FCM_SA` Worker secret. `notify()` writes the `notifications` row
first and queues the push behind it.

**Why.** The `notifications` table is the record of what a user was told; the push is one way to
deliver it. Keeping them in that order means a broken FCM cannot lose a notification, and the feed
the apps read never depends on Google being reachable.

**One row per device.** A device that registers again replaces its token in place, so a rotated
token never leaves a dead row behind, and a token that moves to another device moves with it
(`UNIQUE(device_id)` and `UNIQUE(token)`).

**A rejected token is removed, not retried.** A 404 or an `UNREGISTERED` / `INVALID_ARGUMENT`
answer deletes the row: that token can only fail again.

**Nothing blocks on a push.** `queuePush` hands the work to `waitUntil` when the runtime provides
it, and otherwise lets it run unawaited. A transport error, a missing secret or a slow FCM is logged
as `push.error` / `push.skipped` and dropped; the action that produced the notification has already
committed.

**The credential.** The service account JSON is a Worker secret. It is not in the repo, not in a
migration, and not in a test: the tests generate their own throwaway RSA key and swap the transport
for a fake, so no real credential is ever exercised. The project id is read from the service
account, never hardcoded.

**Rejected.** Sending inline in the request (a slow FCM would slow every action), a second
`push_log` table (the notification row already says what was sent), and storing the token on the
`devices` row (a device can be re-registered under a new user, and the token is per installation,
not per person).
