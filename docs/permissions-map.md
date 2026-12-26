# خريطة الصلاحيات — مفتاح ← المسارات اللي بيحرسها

مولّدة من الكود: `node scripts/permission-map.mjs > docs/permissions-map.md`.
`tests/permission-map.test.mjs` بيفشل لو الملف والكود اختلفوا، أو لو مفتاح في القايمة مش بيحرس أي
حاجة، أو لو حارس صلاحية جنبه فحص دور مكتوب بالإيد.

- المفاتيح في القايمة: **56**
- مفاتيح ليها حارس في الكود: **55**
- مفاتيح ليها حارس في تريجر: **12** — `shifts.manage` (2 ترجر), `final.leave` (1 ترجر), `final.expenses` (1 ترجر), `payroll.write` (8 ترجر), `penalties.manage` (1 ترجر), `weekly_rest.manage` (3 ترجر), `extra_shifts.manage` (2 ترجر), `final.extra_shifts` (1 ترجر), `bonuses.manage` (1 ترجر), `permissions.manage` (2 ترجر), `devices.manage` (1 ترجر), `attendance.edit` (2 ترجر)
- مفاتيح من غير أي حارس: **0**
- حراسات جنبها فحص دور: **2** — createExpense (expenses.ts:32), createExtraShiftRequest (extra-shifts.ts:46)

| المفتاح | المنح | المسارات اللي بيسألوا عنه |
| --- | --- | --- |
| `app.errors.read` | محجوز | listAppLogs (app-logs.ts:46) |
| `app.releases` | محجوز | createAppRelease (app-releases.ts:83)<br>listAppReleases (app-releases.ts:100)<br>updateAppRelease (app-releases.ts:108) |
| `attendance.edit` | قابل للمنح | setAttendanceGrace (attendance.ts:111)<br>editAttendance (attendance.ts:483)<br>manualAttendance (attendance.ts:558)<br>requestEmployeeChange (employee-changes.ts:68)<br>trigger `trg_attendance_source_insert_guard`<br>trigger `trg_attendance_source_update_guard` |
| `attendance.punch` | قابل للمنح | punch (attendance.ts:199)<br>punchPreview (attendance.ts:386) |
| `attendance.read` | قابل للمنح | listShifts (attendance.ts:149)<br>teamAttendance (attendance.ts:426)<br>getDashboard (dashboard.ts:12)<br>listEmployeeChanges (employee-changes.ts:104)<br>getLatenessSettings (lateness-settings.ts:111)<br>attendanceReport (reports.ts:17) |
| `attendance.review` | قابل للمنح | reviewAttendance (attendance.ts:438)<br>reviewAttendance (attendance.ts:452)<br>listObjections (objections.ts:66)<br>decideObjection (objections.ts:87) |
| `attendance.review.override` | محجوز | editAttendance (attendance.ts:495) |
| `attendance.rules` | محجوز | saveLatenessSettings (lateness-settings.ts:135) |
| `attendance.rules.read` | محجوز | getAttendanceGrace (attendance.ts:92) |
| `audit.identity.read` | محجوز | listAuditEvents (audit.ts:37) |
| `audit.read` | قابل للمنح | listAuditEvents (audit.ts:12) |
| `bonuses.manage` | محجوز | createBonusAward (extra-shifts.ts:176)<br>trigger `trg_bonus_award_insert_guard` |
| `bonuses.read` | قابل للمنح | listBonusAwards (extra-shifts.ts:218) |
| `devices.manage` | محجوز | listDevices (identity.ts:147)<br>decideDevice (identity.ts:152)<br>trigger `trg_device_decision_guard` |
| `employees.delete` | محجوز | deleteEmployee (organization.ts:183) |
| `employees.manage` | محجوز | listEmployeeChanges (employee-changes.ts:121)<br>saveJob (organization.ts:82)<br>saveEmployee (organization.ts:102)<br>adminPhoto (photos.ts:111) |
| `employees.read` | قابل للمنح | listEmployees (employees.ts:30)<br>listJobs (organization.ts:55)<br>getEmployee (organization.ts:147) |
| `employees.salary.read` | محجوز | getEmployeeSalaryHistory (organization.ts:172) |
| `expenses.admin` | محجوز | createAdminExpense (expenses.ts:345) |
| `expenses.decide` | قابل للمنح | createPayrollFinalPaySnapshots (payroll.ts:579) |
| `expenses.read` | قابل للمنح | listDeductions (expenses.ts:65) |
| `expenses.review` | قابل للمنح | listDeductions (expenses.ts:64)<br>decideDeduction (expenses.ts:306) |
| `extra_shifts.confirm` | قابل للمنح | createExtraShiftRequest (extra-shifts.ts:46)<br>confirmExtraShiftRequest (extra-shifts.ts:83) |
| `extra_shifts.manage` | محجوز | decideExtraShiftRequest (extra-shifts.ts:115)<br>createExtraShiftCatalog (extra-shifts.ts:136)<br>addExtraShiftPrice (extra-shifts.ts:157)<br>trigger `trg_extra_shift_catalog_insert_guard`<br>trigger `trg_extra_shift_price_insert_guard` |
| `extra_shifts.read` | قابل للمنح | listExtraShiftRequests (extra-shifts.ts:198)<br>listExtraShiftCatalog (extra-shifts.ts:236) |
| `extra_shifts.request` | قابل للمنح | createExtraShiftRequest (extra-shifts.ts:46) |
| `final.attendance` | قابل للمنح | (module) (employee-changes.ts:33) |
| `final.expenses` | قابل للمنح | decideDeduction (expenses.ts:315)<br>trigger `trg_deduction_decision_actor` |
| `final.extra_shifts` | قابل للمنح | (module) (employee-changes.ts:34)<br>trigger `trg_extra_shift_request_transition_guard` |
| `final.leave` | قابل للمنح | (module) (employee-changes.ts:32)<br>trigger `trg_weekly_rest_decision_ops` |
| `final.site_move` | قابل للمنح | (module) (employee-changes.ts:31) |
| `final.worktime` | قابل للمنح | (module) (employee-changes.ts:30) |
| `leave.decide` | قابل للمنح | decideWeeklyRest (weekly-rest.ts:146) |
| `leave.read` | قابل للمنح | listWeeklyRest (weekly-rest.ts:82) |
| `payroll.adjust` | محجوز | createSalaryHistory (salary-history.ts:27) |
| `payroll.approve` | محجوز | approvePayrollPeriod (payroll-approval.ts:92)<br>createPayrollFinalPaySnapshots (payroll.ts:534) |
| `payroll.calculate` | قابل للمنح | releasePayrollLock (admin-locks.ts:60)<br>freezePayrollRoster (payroll-roster.ts:27)<br>createPayrollPeriod (payroll.ts:38)<br>createPayrollSnapshots (payroll.ts:72)<br>createPayrollDayCalculations (payroll.ts:154) |
| `payroll.close` | محجوز | closePayrollPeriod (payroll-close.ts:29) |
| `payroll.read` | قابل للمنح | (module) (admin-locks.ts:29)<br>getDashboard (dashboard.ts:12)<br>listPayrollFinalPaySnapshots (payroll-approval.ts:39)<br>listPayrollRoster (payroll-roster.ts:63)<br>listPayrollPeriods (payroll.ts:63)<br>listPayrollDayCalculations (payroll.ts:350)<br>getPayrollReconciliation (payroll.ts:377)<br>payrollMonthReport (reports.ts:61) |
| `payroll.write` | محجوز | trigger `trg_payroll_snapshot_insert_ops`<br>trigger `trg_payroll_calculation_lock_insert`<br>trigger `trg_payroll_calculation_lock_update`<br>trigger `trg_payroll_day_calculation_insert_guard`<br>trigger `trg_payroll_roster_manifest_insert_guard`<br>trigger `trg_payroll_lateness_reservation_insert_guard`<br>trigger `trg_payroll_earnings_insert_guard`<br>trigger `trg_final_pay_insert_guard` |
| `penalties.create` | قابل للمنح | listDeductions (expenses.ts:69)<br>createPenalty (penalties.ts:32)<br>listPenalties (penalties.ts:78)<br>listPenaltyRules (penalties.ts:132) |
| `penalties.decide` | قابل للمنح | createPayrollFinalPaySnapshots (payroll.ts:581)<br>decidePenalty (penalties.ts:112) |
| `penalties.manage` | محجوز | createPenaltyRule (penalties.ts:142)<br>trigger `trg_penalty_rule_create_ops` |
| `penalties.read` | قابل للمنح | listDeductions (expenses.ts:70)<br>listPenalties (penalties.ts:79)<br>listPenaltyRules (penalties.ts:133) |
| `permissions.manage` | محجوز | saveFinalApprovalSetting (employee-changes.ts:51)<br>setUserPermissionOverride (permissions.ts:48)<br>patchSetting (settings.ts:29)<br>trigger `trg_permission_override_insert_guard`<br>trigger `trg_permission_override_update_guard` |
| `permissions.read` | قابل للمنح | listFinalApprovalSettings (employee-changes.ts:44)<br>listPermissionCatalog (permissions.ts:30)<br>listUserPermissions (permissions.ts:35)<br>getSettings (settings.ts:20) |
| `requests.add` | قابل للمنح | createExpense (expenses.ts:32)<br>editExpense (expenses.ts:152)<br>cancelExpense (expenses.ts:187)<br>requestWeeklyRest (weekly-rest.ts:27) |
| `self.attendance.read` | قابل للمنح | myAttendance (attendance.ts:297)<br>createObjection (objections.ts:23)<br>listMyObjections (objections.ts:55) |
| `self.payroll.read` | قابل للمنح | listDeductions (expenses.ts:62)<br>listDeductions (expenses.ts:67)<br>myMovements (expenses.ts:210) |
| `self.view` | قابل للمنح | myPayslip (me.ts:65)<br>myMoney (me.ts:121) |
| `shifts.manage` | محجوز | createShift (attendance.ts:127)<br>listShifts (attendance.ts:149)<br>assignShift (attendance.ts:154)<br>trigger `trg_shift_assignment_active_insert`<br>trigger `trg_shift_assignment_closure_insert_guard` |
| `sites.manage` | قابل للمنح | setSiteGeofence (attendance.ts:183)<br>saveSite (organization.ts:60) |
| `sites.read` | قابل للمنح | listSites (organization.ts:43) |
| `users.manage` | محجوز | mutateGeneralSupervisorAssignment (supervisor-assignments.ts:27)<br>createUser (users.ts:41)<br>updateUser (users.ts:59)<br>adminResetPassword (users.ts:109) |
| `users.read` | قابل للمنح | listGeneralSupervisorAssignments (supervisor-assignments.ts:16)<br>listUsers (users.ts:36) |
| `weekly_rest.manage` | محجوز | cancelWeeklyRestDay (rest-days.ts:40)<br>restoreWeeklyRestDay (rest-days.ts:67)<br>(module) (weekly-rest-schedule.ts:18)<br>trigger `trg_employee_weekly_rest_schedule_insert_guard`<br>trigger `trg_employee_weekly_rest_schedule_update_guard`<br>trigger `trg_employee_weekly_rest_schedule_delete_guard` |
