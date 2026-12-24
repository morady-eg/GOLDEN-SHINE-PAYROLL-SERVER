# Initial release gates

- [ ] Unauthenticated requests cannot access protected routes.
- [ ] Client-supplied role / employee / site identifiers never grant access.
- [ ] Employee A cannot read Employee B.
- [ ] General supervisor cannot access financial data or attachments.
- [ ] GM and deputy accounts do not receive approver identity.
- [ ] Self-approval is rejected.
- [ ] Duplicate concurrent approval applies exactly once.
- [ ] Carryover expenses count toward the target month's deduction cap.
- [ ] Deductions cannot exceed base salary.
- [ ] Weekly rest cannot be paid twice; rejected attendance is unpaid.
- [ ] Closed payroll period rejects financial mutations.
- [ ] Password reset does not unblock a blocked device.
- [ ] Audit failure cannot leave an untraceable financial mutation.
- [ ] Payroll is deterministic and matches the reference engine.

- [ ] Login rejects unknown users and wrong passwords without revealing which field failed.
- [ ] Login rate limit persists across Worker instances and fails closed on D1 errors.
- [ ] New devices remain pending until ops_manager approval.
- [ ] Blocked devices cannot log in; blocking revokes all their active sessions.
- [ ] Only ops_manager can list or decide device states.
- [ ] An approver cannot approve/block/unblock their own account or linked employee account.
- [ ] Concurrent device decisions cannot produce duplicate or misleading audit events.
- [ ] Forced password change blocks protected routes except password change and logout.
- [ ] Password change requires current password, rotates token_version, revokes all sessions and audits atomically.
- [ ] Device fingerprint spoofing is not considered prevented until platform attestation is integrated.

- [ ] Ops Manager receives every permission in the current server catalog.
- [ ] General supervisor receives no financial or attachment permissions.
- [ ] User permission overrides cannot elevate outside the role ceiling.
- [ ] User creation requires valid role, unique username, unique employee link and strong initial password.
- [ ] Newly created accounts are forced to change password.
- [ ] User role/status changes rotate token_version and revoke all sessions.
- [ ] An operator cannot change their own role or deactivate their own account.
- [ ] User create/update audit entries exist only after successful state changes.
- [ ] Every future business endpoint enforces permission AND row/site scope; returning a permission list alone is not authorization.

- [ ] An account cannot be linked to a non-existent employee; the database rejects the link.
- [ ] An employee linked to a login account cannot be deleted.
- [ ] Duplicate employee codes, site codes and job codes are rejected.
- [ ] A general supervisor cannot widen employee visibility with site_id, supervisor_id or employee_id query parameters.
- [ ] A general supervisor with no linked employee account receives an empty employee list.
- [ ] Employee directory responses never include salary, national ID, attachment paths or approver identity.
- [ ] Pagination bounds are enforced and search input cannot alter SQL structure.
