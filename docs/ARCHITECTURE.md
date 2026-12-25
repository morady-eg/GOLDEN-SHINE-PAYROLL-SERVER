# Architecture v1

Cloudflare Worker (TypeScript) is the sole public API boundary; D1 is the initial relational store. Mobile clients only submit requests and display server responses. All authorization, business decisions and financial calculations remain server-side.

Modules: identity/sessions; authorization/scope; employees/organization; attendance/shifts; weekly rest/leave; expenses/penalties/bonuses/extra shifts; payroll; closing/adjustments; reports; audit/notifications.

Financial invariants:
- Daily rate = base salary / 30; every month is 30 days.
- Weekly rest is paid at most once.
- Rejected attendance is unpaid.
- Closed periods reject changes affecting that period.
- Deductions include same-month expenses, penalties and server-calculated lateness; their reserved total cannot exceed the monthly base salary. Uncollected deductions are informational only and never carry forward to another month.
- Money is integer piastres; rounding is centralized.
- Approved historical movements are corrected through reversal/adjustment events, not silent edits.

Payroll lifecycle: collect approved source events -> validate -> calculate payable days/base pay -> reconcile source events -> create immutable final-pay snapshots -> deputy_accounts approves the exact snapshot digest -> Ops closes the month. Ops may approve only when no active deputy_accounts account exists; that fallback is explicitly recorded. The approver cannot be the period/snapshot preparer or a linked employee in the roster. D1 freezes the reviewed roster and payroll inputs after approval; close is rejected without that approval. Deductions are allocated in penalty, lateness, expense order and are capped at frozen base pay, preserving bonuses/extra-shift earnings. Uncollected deductions are informational only and never carry forward.

Migration: keep old backend authoritative; run both engines in parallel on controlled fixtures; compare payroll results before switching clients.

## Organization and employee directory
- Sites and jobs are stable UUID entities; employee records reference both by foreign key.
- General supervisors are standalone user identities and must have `users.employee_id = NULL`; they have no home site and no employee self-service identity.
- Supervisor scope is stored in `general_supervisor_assignments(supervisor_user_id, employee_id)`, independent of site. One employee may have only one active general-supervisor assignment; one supervisor may cover employees from multiple sites.
- Existing `employees.supervisor_employee_id` relationships are copied into the assignment table by migration 0041, then legacy GS employee links and employee supervisor pointers are cleared.
- The initial employee list response deliberately excludes salary, national ID, attachments and approver identity.
- General supervisors see only explicitly assigned employees. The server derives this scope from the authenticated user ID; a site filter can narrow the assigned set but cannot widen it.
- GM, deputy_accounts and ops_manager may read the directory according to the current role ceiling. This does not imply access to payroll or attachments.

## Organization administration endpoints
- `GET /sites` requires `sites.read`; `GET /jobs` requires `employees.read`.
- Site create/update requires `sites.manage`; job and employee create/update requires `employees.manage`.
- Records are deactivated/terminated rather than hard-deleted, preserving historical references.
- Employee creation/update validates active site/job references. The legacy `supervisor_employee_id` field is rejected for new writes; use the explicit assignment endpoints.
- `GET /admin/general-supervisor-assignments` and `POST /admin/general-supervisor-assignments` are Ops-only. Assign/remove operations are audited with actor, before/after and request ID.
- Ops-only user administration additionally checks `users.read` for listing and `users.manage` for create/update; device listing and decisions require `devices.manage`; GS assignment listing/mutations require `users.read`/`users.manage`. These checks use effective permissions after per-user revocations, not only the role gate.
- Mutations write audit records in the same D1 batch as the data change. Request bodies are bounded by actual streamed bytes, not only Content-Length.

## Database-enforced organization invariants (migrations 0005 and 0041)
- Employee site and job references must remain active on insert and when changed.
- A general-supervisor user must have no employee link; D1 triggers reject both insert and update attempts that attach one.
- Active assignments require an active general-supervisor user, an active employee, and an active Ops assignment actor. Ops alone may remove an assignment.
- A partial unique index allows only one active general-supervisor assignment per employee. A GS account cannot be demoted or deactivated while active assignments remain; remove assignments first.
- Employee termination remains allowed; historical assignment records are retained for audit and historical review.
- Sites/jobs cannot be deactivated while active employees still depend on them.

## Supervisor scope across sites
- A general supervisor has no home site. They may be assigned employees from any number of sites.
- The employee directory, attendance review, expense handoff, weekly-rest requests, extra-shift review, and penalty creation are scoped by active assignment rows, not by `employees.supervisor_employee_id` or site equality.
- A GS site list contains only sites that currently contain explicitly assigned employees; this does not create a home-site relationship or limit cross-site assignments.
- Database triggers for weekly rest, expense handoff, penalties, deductions, and extra shifts enforce the same assignment scope as the API.

## Employee account lifecycle
- General-supervisor login accounts must have `employee_id = NULL`; they do not inherit employee attendance punch or self-service permissions.
- Employee login/session checks remain tied to the employee's active status. General-supervisor sessions are validated as standalone user accounts.

## Attendance v1
- Shift definitions use local wall-clock start/end times; end <= start denotes an overnight shift. Assignments are effective-dated and overlapping assignments are rejected.
- Each site must have configured latitude/longitude, geofence radius and IANA timezone before punches are accepted.
- Punch identity is derived only from the authenticated session's linked employee; no client employee/site/shift/work-date ID is accepted.
- Work date is derived on the server in the site's timezone and anchored to shift start for overnight shifts. Shift start/end/grace and site ID are snapshotted on the attendance row.
- Server records UTC timestamps, reported GPS coordinates/accuracy and calculated distance. Outside-fence, poor-accuracy or out-of-window punches enter pending_review and do not count as accepted attendance.
- A general supervisor can review only employees explicitly assigned to that user, including across sites. GS accounts remain unlinked through `users.employee_id`; a separate `general_supervisor_identity` mapping identifies the GS own employee record solely for self-action prevention. GS financial/attendance actions fail closed until this mapping exists. Rejected attendance remains unpaid until an explicit reviewed correction workflow is designed.
- GPS coordinates are client-reported evidence, not device attestation; spoofing is not cryptographically prevented in this version.
- Payroll must consume accepted attendance only. Pending-review and rejected rows must never be counted as payable days.

- A clean clock-in begins in_progress; only a completed clock-in + clock-out pair becomes accepted. An incomplete punch is never payable by the payroll engine.
