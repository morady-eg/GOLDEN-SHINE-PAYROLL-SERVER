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
