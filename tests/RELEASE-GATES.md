# Initial release gates

- [ ] Unauthenticated requests cannot access protected routes.
- [ ] Client-supplied role / employee / site identifiers never grant access.
- [ ] Employee A cannot read Employee B.
- [ ] General supervisor cannot access financial data or attachments.
- [ ] GM and deputy accounts do not receive approver identity.
- [x] Deputy_accounts or a different Ops account can approve a complete final-pay roster; the period/snapshot preparer cannot self-approve, and Ops performs the separate close action (migration 0043 + route tests).
- [x] D1 rejects close without deputy approval and freezes reviewed payroll inputs after approval (migration 0043 + financial invariant tests).
- [x] Financial ledger self-approval is rejected by a database trigger (SQLite behavior test).
- [x] Duplicate concurrent approval applies exactly once in local Miniflare D1: deputy_accounts and an independent Ops reviewer race; one approval row and one audit event remain.
- [ ] Uncollected deductions remain informational and are never carried forward to another month.
- [x] Same-month expense, penalty and lateness reservations cannot exceed the monthly base salary (migration 0042; financial invariant test).
- [x] Payroll-day tests verify approved rest is paid at most once, overlapping/alternate rest does not double-pay, multiple approved rest days fail closed, and rejected attendance remains unpaid.
- [x] Closed payroll period rejects direct D1 financial writes, updates, deletes, and reopening (Miniflare D1 integration test).
- [ ] Password reset does not unblock a blocked device.
- [x] Financial creation/decision audit rows are written in the same SQLite transaction; append-only audit tables reject update/delete (SQLite behavior test).
- [ ] Payroll is deterministic and matches the reference engine.
- [x] Local Miniflare D1 verifies the approval digest/close sequence, immutable approval and period identity, and concurrent monthly deduction-cap writes.
- [ ] Verify remote Cloudflare D1 batch rollback and concurrent duplicate Worker requests on Staging before production.

- [ ] Login rejects unknown users and wrong passwords without revealing which field failed.
- [ ] Login rate limit persists across Worker instances and fails closed on D1 errors.
- [ ] New devices remain pending until ops_manager approval.
- [ ] Blocked devices cannot log in; blocking revokes all their active sessions.
- [ ] Only ops_manager can list or decide device states.
- [x] An approver cannot approve/block/unblock their own account or linked employee account (identity and financial DB guards).
- [ ] Concurrent device decisions cannot produce duplicate or misleading audit events.
- [ ] Forced password change blocks protected routes except password change and logout.
- [ ] Password change requires current password, rotates token_version, revokes all sessions and audits atomically.
- [ ] Device fingerprint spoofing is not considered prevented until platform attestation is integrated.

- [x] Ops Manager receives every permission in the current server catalog (role-ceiling unit test).
- [x] General supervisor has no final financial decision, payroll, money, audit or attachment permissions; administrative expense review and penalty creation remain allowed (role-ceiling unit test).
- [x] User permission overrides cannot elevate outside the role ceiling; overrides can only revoke within the role ceiling or restore a prior revocation, require an Ops actor and reason, and cannot edit the actor's own account (API + D1 trigger tests).
- [ ] User creation requires valid role, unique username, unique employee link and strong initial password.
- [ ] Newly created accounts are forced to change password.
- [ ] User role/status changes rotate token_version and revoke all sessions.
- [ ] An operator cannot change their own role or deactivate their own account.
- [ ] User create/update audit entries exist only after successful state changes.
- [x] Permission catalog, per-user effective permission listing, and Ops-only revocation API are wired to Worker routes; D1 writes create append-only before/after audit events.
- [x] Revoking `users.read`, `users.manage`, or `devices.manage` blocks the corresponding user directory/mutations, device management, and GS assignment routes (admin-permissions regression tests).
- [x] GM/deputy audit reads mask actor user IDs and names; Ops audit reads retain actor identity (audit API tests).
- [ ] Notification center and push delivery: not implemented. Define event-to-recipient rules, in-app read state, retention, and whether push delivery is required before implementation.
- [ ] Every future business endpoint enforces permission AND row/site scope; returning a permission list alone is not authorization.

- [ ] An account cannot be linked to a non-existent employee; the database rejects the link.
- [ ] An employee linked to a login account cannot be deleted.
- [ ] Duplicate employee codes, site codes and job codes are rejected.
- [ ] A general supervisor cannot widen employee visibility with site_id, supervisor_id or employee_id query parameters.
- [x] General supervisors are standalone accounts with `employee_id = NULL`; their employee list is derived only from explicit active assignments across sites.
- [ ] Employee directory responses never include salary, national ID, attachment paths or approver identity.
- [ ] Pagination bounds are enforced and search input cannot alter SQL structure.

- [ ] Every organization endpoint enforces its permission server-side.
- [ ] Non-ops roles cannot create or update sites, jobs or employees even with forged IDs.
- [ ] Employee creation rejects inactive/missing site or job references.
- [ ] Employee supervisor must be an active employee linked to an active general_supervisor account.
- [ ] Employee reporting-line updates reject self-reference and all descendant cycles.
- [ ] Employee/site/job changes and audit records commit atomically; failed writes create no audit event.
- [ ] Request bodies exceeding 8 KiB are rejected even without Content-Length.
- [ ] Site/job/employee identifiers are generated by the server for create operations.

- [ ] D1 triggers reject inactive/missing site and job references even when SQL bypasses the API.
- [ ] D1 triggers reject supervisors without an active general_supervisor account.
- [ ] D1 recursive trigger rejects reporting-line cycles under direct SQL writes.
- [ ] A supervisor account cannot be demoted/deactivated/unlinked while active employees report to it.
- [ ] A site/job cannot be deactivated while active employees reference it.

- [ ] General supervisor list/search is restricted to explicit active assignments, across any number of sites.
- [ ] A site filter can narrow assigned employees but cannot widen the assignment scope.
- [ ] API and D1 reject assignments to inactive supervisors/employees and enforce one active GS per employee.
- [ ] Only Ops can deactivate assignments; direct DELETE is rejected.

- [x] General-supervisor accounts have no employee link; employee login accounts require an active employee link.
- [ ] A suspended/terminated employee cannot log in, and an existing session is denied on its next request.

## Attendance release gates
- [ ] Employee punch identity comes from session employee_id; forged employee/site/shift/work_date fields are ignored.
- [ ] Employee without active linked employee record cannot punch.
- [ ] Punch is denied when site geofence or effective shift assignment is missing.
- [ ] Invalid latitude/longitude/accuracy, timezone and inactive site are rejected.
- [ ] Distance calculation is correct at equator, high latitude, and across longitude wrap.
- [ ] Outside-radius, accuracy >50m, and out-of-window punches become pending_review, never accepted.
- [ ] Work date and late minutes are correct around midnight, overnight shifts, grace boundaries and DST/timezone transitions.
- [ ] One employee cannot create two attendance rows for one work date, including concurrent punches.
- [ ] Concurrent clock-out requests apply at most once; clock-out must be after clock-in.
- [ ] Supervisor attendance listing and review are limited to explicitly assigned employees across sites.
- [ ] GM/deputy attendance responses never expose reviewer identity.
- [ ] Self-review is rejected; only pending_review rows can be reviewed; rejection requires a reason.
- [ ] Review and attendance mutations write audit records atomically.
- [ ] Payroll counts accepted attendance only; pending_review/rejected are unpaid.
- [ ] GPS spoofing limitations are documented; do not represent client GPS as attested device location.

- [ ] A valid clock-in alone remains in_progress and is not payable; only a valid completed punch pair becomes accepted.
- [ ] A supervisor cannot accept an attendance record until both clock-in and clock-out exist.
- [ ] Assignments referencing inactive shifts cannot be used for new punches.

## Weekly rest workflow gates
- [ ] Employees can request only their own future rest date.
- [ ] General supervisors can request only for active employees explicitly assigned to them, across sites.
- [ ] Non-ops roles cannot approve or reject weekly rest requests, even with forged permission overrides.
- [ ] A rest request can be approved only once; concurrent decisions produce one result and one audit event.
- [ ] An employee cannot have two pending/approved weekly-rest requests in the same week.
- [ ] Past-dated requests and decisions after the rest date are rejected.
- [ ] Request and decision audit rows commit atomically with their state changes.
- [x] Approved weekly-rest requests are consumed once; an unused approved alternate day replaces the fixed rest day in that Monday–Sunday week, and duplicate approved rest dates fail closed.
- [ ] Cancellation/replacement semantics are defined and tested before exposing cancellation.

## Financial foundation gates
- [x] Apply the complete migration chain through 0042 in order against disposable local D1/SQLite; the migration-chain integration test checks all migrations.
- [ ] Reject deduction amount 0, negative, fractional-piastre, or non-integer values.
- [x] A deduction reservation is counted while pending_supervisor, pending_ops, approved, or applied (SQLite behavior test).
- [x] A one-piastre-over-cap insert is rejected; amount/source identity updates are immutable (SQLite behavior test).
- [x] Rejected entries release the reservation; applied entries remain counted (SQLite behavior test).
- [ ] Concurrent reservations cannot exceed the employee's monthly base salary cap (must also be verified against actual D1 concurrency).
- [ ] Deductions cannot be moved to another employee/month or have source identity rewritten.
- [x] Deleting ledger entries is rejected; corrections use explicit compensating entries in a later reviewed design (SQLite behavior test).
- [x] Closed payroll periods reject new deductions and all deduction updates (SQLite behavior test).
- [x] Only an active ops_manager can close a period; pending items block close and a closed period cannot reopen (SQLite behavior test).
- [x] Salary snapshot rows are immutable after creation (SQLite behavior test).
- [ ] Validate D1 batch atomicity and trigger behavior on actual local D1, not only generic SQLite.

- [x] Financial ledger creation and every status transition require a request correlation ID and create immutable before/after approval history (SQLite behavior test).
- [x] Pending-ops approvals/rejections require an active ops_manager distinct from the requester (SQLite behavior test).
- [x] Supervisor handoff/rejection requires an active general_supervisor who is the employee's direct supervisor in the same site (database trigger; dedicated positive/negative fixtures still required).
- [ ] Audit actor visibility is masked for GM/deputy_accounts in every future financial response.
- [ ] D1 transaction/batch atomicity and concurrent approval behavior are verified against actual local D1.

## Remote D1 / staging isolation gates
- [ ] A dedicated disposable Cloudflare D1 database exists for this repository's new schema; it is not the existing payroll production database or a legacy test Worker binding.
- [ ] The staging Worker is bound only to that disposable D1 database; verify the deployed binding through the Cloudflare API before any write test.
- [ ] Apply migrations 0001–0042 to the disposable remote D1 database and verify the complete schema plus `PRAGMA foreign_key_check`.
- [ ] Exercise Worker endpoints against that staging binding: payroll period creation, roster freeze, salary snapshots, day calculation, lateness reservation, final-pay snapshot, reconciliation and close.
- [ ] Verify D1 batch rollback with a deliberately failing statement in a disposable transaction/batch and confirm no earlier statement committed.
- [ ] Verify concurrent duplicate requests and concurrent financial approvals against the same staging D1 database; assert exactly one durable state transition and one audit event.
- [ ] Verify closed-period write guards against direct D1 writes after a successful close.
- [ ] Confirm no staging test uses a Worker whose D1 binding points to a production database.

