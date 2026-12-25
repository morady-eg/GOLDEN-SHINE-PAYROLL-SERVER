/**
 * Decision logic for the one-time Staging Ops bootstrap's approve step.
 *
 * Re-running the workflow used to abort with exit 1 as soon as there was no pending
 * device left to approve, which made a successful first run look like a failure on every
 * re-run. The step is idempotent now: "nothing to approve" is a success, and it says why.
 *
 * A missing account is still an error: a mistyped username must never be reported as a
 * successful no-op.
 */
export function approvalOutcome(matches, account, username) {
  if (!account) throw new Error("No active Ops account named " + username + " exists on Staging; refusing to report success.");
  if (!Array.isArray(matches)) throw new Error("The pending-device lookup did not return a list.");
  if (matches.length > 1) throw new Error("Expected at most one pending device for " + username + "; found " + matches.length + ". Inspect Staging before retrying.");
  if (matches.length === 1) {
    if (matches[0].username !== username) throw new Error("The pending-device lookup returned a device for a different account.");
    return { action: "approve", device: matches[0] };
  }
  if (Number(account.approved_devices) > 0) return { action: "noop", reason: "already-approved" };
  if (Number(account.must_change_password) === 0) return { action: "noop", reason: "password-already-changed" };
  if (Number(account.pending_devices) === 0) return { action: "noop", reason: "no-pending-device" };
  return { action: "noop", reason: "pending-device-not-eligible" };
}

export function noopMessage(reason, username) {
  switch (reason) {
    case "already-approved":
      return "STAGING: nothing to approve for " + username + " — the first Ops device is already approved. No change was made.";
    case "password-already-changed":
      return "STAGING: nothing to approve for " + username + " — the account has already completed its initial password change. No change was made.";
    case "no-pending-device":
      return "STAGING: nothing to approve for " + username + " — no pending device is registered for it yet. No change was made.";
    default:
      return "STAGING: nothing to approve for " + username + " — its pending device does not match the bootstrap filter (for example the password was already changed). No change was made.";
  }
}
