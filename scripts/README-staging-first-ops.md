# First Ops account on isolated Staging

This is a one-time bootstrap helper for the isolated D1 database pinned in
`wrangler.toml`. It is deliberately not an HTTP endpoint and must never be
used against production.

## Preconditions

- Work from this repository root on a trusted computer.
- Install the repository dependencies with `npm ci`.
- Authenticate Wrangler with the Cloudflare account that owns the Staging D1 database.
- Confirm `wrangler.toml` still names the dedicated Staging Worker/database.
- Keep the initial password private. The script prompts without echoing it; do not
  put it in a command argument, environment variable, shell history, or chat.

## Create the first Ops user

```sh
node scripts/bootstrap-first-staging-ops.mjs
```

The script pins both the database name and database UUID, verifies that Wrangler
can see that exact database, and refuses to write unless users, devices, sessions,
and audit events are all empty. It creates only one `ops_manager` user with
`must_change_password=1`, using the same PBKDF2-SHA256/310000 format as the Worker.
It then writes a system-attributed audit event.

If the script stops after reporting that the user row was created but before the
audit write is confirmed, stop and inspect Staging; do not rerun the create step.

## Approve the first Ops device

1. Log in once from the intended device using the new Ops username and initial
   password. The Worker should create one pending device and reject the login with
   `DEVICE_PENDING_APPROVAL`.
2. From the repository root, run:

```sh
node scripts/bootstrap-first-staging-ops.mjs --approve-device <ops-username>
```

This phase only approves exactly one pending device belonging to the named active
first Ops user, while the forced password change is still pending and no device
for that user is already approved. It records a system-attributed audit event.
After approval, log in again and change the initial password immediately.

## Safety boundaries

- Both phases refuse to run unless the local Wrangler config and Cloudflare D1
  listing match the hard-coded Staging database name and UUID.
- The script never reads or writes the production database and never deploys a Worker.
- The first-user phase refuses any non-empty identity/audit tables.
- Device approval is limited to one pending device for the first Ops account.
- Do not use this helper again after initial bootstrap. Normal user/device
  administration must happen through the authenticated Ops API.
