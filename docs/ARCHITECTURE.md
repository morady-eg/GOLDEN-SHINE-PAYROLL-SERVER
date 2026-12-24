# Architecture v1

Cloudflare Worker (TypeScript) is the sole public API boundary; D1 is the initial relational store. Mobile clients only submit requests and display server responses. All authorization, business decisions and financial calculations remain server-side.

Modules: identity/sessions; authorization/scope; employees/organization; attendance/shifts; weekly rest/leave; expenses/penalties/bonuses/extra shifts; payroll; closing/adjustments; reports; audit/notifications.

Financial invariants:
- Daily rate = base salary / 30; every month is 30 days.
- Weekly rest is paid at most once.
- Rejected attendance is unpaid.
- Closed periods reject changes affecting that period.
- Deductions include penalties, lateness and expenses; the total deduction ceiling is the frozen monthly base salary. Uncollected amounts are informational and are not carried into another month.
- Money is integer piastres; rounding is centralized.
- Approved historical movements are corrected through reversal/adjustment events, not silent edits.

Payroll lifecycle: collect approved source events -> validate -> calculate draft -> reconcile -> approve -> immutable snapshot -> close. Store source IDs/versions and calculation version for deterministic reproduction.

Migration: keep old backend authoritative; run both engines in parallel on controlled fixtures; compare payroll results before switching clients.

## Organization and employee directory
- Sites and jobs are stable UUID entities; employee records reference both by foreign key.
- An employee may have one direct supervisor employee link. The link cannot point to the same employee.
- A login account may link to at most one employee; the existing unique index enforces one account per employee.
- The employee link is validated by database triggers because the identity table was created before the employee directory.
- The initial employee list response deliberately excludes salary, national ID, attachments and approver identity.
- General supervisors see only themselves and their directly assigned employees across all sites. The server derives this scope from the authenticated account's employee link; request query parameters cannot widen it.
- GM, deputy_accounts and ops_manager may read the directory according to the current role ceiling. This does not imply access to payroll or attachments.

## Organization administration endpoints
- `GET /sites` requires `sites.read`; `GET /jobs` requires `employees.read`.
- Site create/update requires `sites.manage`; job and employee create/update requires `employees.manage`.
- Records are deactivated/terminated rather than hard-deleted, preserving historical references.
- Employee creation/update validates active site/job references. A supervisor assignment is accepted only when that employee is active and linked to an active general_supervisor login.
- Updating a reporting line rejects self-reference and descendant cycles.
- Mutations write audit records in the same D1 batch as the data change. Request bodies are bounded by actual streamed bytes, not only Content-Length.

## Database-enforced organization invariants (migration 0005)
- Employee site and job references must remain active on insert and when changed.
- A supervisor must be an active employee linked to an active general_supervisor login; this is enforced in D1 triggers as well as API validation.
- Reporting-line cycles are rejected by a recursive trigger, including direct SQL writes.
- A general-supervisor account cannot be demoted, deactivated or unlinked while active employees report to it; reassign reports first.
- Sites/jobs cannot be deactivated while active employees still depend on them.

## Supervisor reporting-line scope
- A general supervisor is not assigned to a site for authorization purposes. The authenticated supervisor employee ID and the direct reporting relationship are the only scope boundaries.
- General supervisors can view and process their direct reports across multiple sites; caller-supplied site, employee, or supervisor IDs cannot widen that scope.
- Site listings for general supervisors show only active sites currently used by their active direct reports. This is informational and does not restrict authorization.
- D1 triggers enforce the reporting-line relationship for attendance review, expense handoff, penalties, extra shifts, and weekly rest even when SQL bypasses the API.
- A supervisor account cannot be demoted, deactivated, or unlinked while active direct reports remain assigned; reassign reports first.

## Employee account lifecycle
- General-supervisor login accounts must be linked to an existing active employee. API validation and a D1 trigger enforce this.
- Login rejects accounts linked to suspended or terminated employees. Session validation repeats the check on every protected request, so changing employee status invalidates access without waiting for token expiry.

## Attendance v1
- Shift definitions use local wall-clock start/end times; end <= start denotes an overnight shift. Assignments are effective-dated and overlapping assignments are rejected.
- Each site must have configured latitude/longitude, geofence radius and IANA timezone before punches are accepted.
- Punch identity is derived only from the authenticated session's linked employee; no client employee/site/shift/work-date ID is accepted.
- Work date is derived on the server in the site's timezone and anchored to shift start for overnight shifts. Shift start/end/grace and site ID are snapshotted on the attendance row.
- Server records UTC timestamps, reported GPS coordinates/accuracy and calculated distance. Outside-fence, poor-accuracy or out-of-window punches enter pending_review and do not count as accepted attendance.
- A general supervisor can review only their direct reports. Self-review is blocked. Rejected attendance remains unpaid until an explicit reviewed correction workflow is designed.
- GPS coordinates are client-reported evidence, not device attestation; spoofing is not cryptographically prevented in this version.
- Payroll must consume accepted attendance only. Pending-review and rejected rows must never be counted as payable days.

- A clean clock-in begins in_progress; only a completed clock-in + clock-out pair becomes accepted. An incomplete punch is never payable by the payroll engine.
