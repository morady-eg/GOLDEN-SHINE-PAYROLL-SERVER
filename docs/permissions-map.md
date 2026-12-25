# خريطة الصلاحيات — مفتاح ← المسارات اللي بيحرسها

مولّدة من الكود: `node scripts/permission-map.mjs > docs/permissions-map.md`.
`tests/permission-map.test.mjs` بيفشل لو الملف والكود اختلفوا، أو لو مفتاح في القايمة مش بيحرس أي
حاجة، أو لو حارس صلاحية جنبه فحص دور مكتوب بالإيد.

- المفاتيح في القايمة: **53**
- مفاتيح ليها حارس واحد على الأقل: **53**
- مفاتيح من غير أي حارس: **0**
- حراسات جنبها فحص دور: **2** — createExpense (expenses.ts:30), createExtraShiftRequest (extra-shifts.ts:45)

| المفتاح | المنح | المسارات اللي بيسألوا عنه |
| --- | --- | --- |
| `app.releases` | محجوز | createAppRelease (app-releases.ts:83)<br>listAppReleases (app-releases.ts:100)<br>updateAppRelease (app-releases.ts:108) |
| `attendance.edit` | قابل للمنح | getAttendanceGrace (attendance.ts:89)<br>setAttendanceGrace (attendance.ts:108)<br>editAttendance (attendance.ts:321)<br>manualAttendance (attendance.ts:396)<br>requestEmployeeChange (employee-changes.ts:68) |
| `attendance.punch` | قابل للمنح | punch (attendance.ts:196) |
| `attendance.read` | قابل للمنح | listShifts (attendance.ts:146)<br>teamAttendance (attendance.ts:264)<br>getDashboard (dashboard.ts:12)<br>listEmployeeChanges (employee-changes.ts:104)<br>getLatenessSettings (lateness-settings.ts:93)<br>attendanceReport (reports.ts:17) |
| `attendance.review` | قابل للمنح | reviewAttendance (attendance.ts:276)<br>reviewAttendance (attendance.ts:290) |
| `attendance.review.override` | محجوز | editAttendance (attendance.ts:333) |
| `attendance.rules` | محجوز | saveLatenessSettings (lateness-settings.ts:117) |
| `audit.identity.read` | محجوز | listAuditEvents (audit.ts:37) |
| `audit.read` | قابل للمنح | listAuditEvents (audit.ts:12) |
| `bonuses.manage` | قابل للمنح | createBonusAward (extra-shifts.ts:175) |
| `bonuses.read` | قابل للمنح | listBonusAwards (extra-shifts.ts:216) |
| `devices.manage` | قابل للمنح | listDevices (identity.ts:144)<br>decideDevice (identity.ts:149) |
| `employees.delete` | محجوز | deleteEmployee (organization.ts:175) |
| `employees.manage` | محجوز | listEmployeeChanges (employee-changes.ts:121)<br>saveJob (organization.ts:82)<br>saveEmployee (organization.ts:102)<br>adminPhoto (photos.ts:111) |
| `employees.read` | قابل للمنح | listEmployees (employees.ts:30)<br>listJobs (organization.ts:55)<br>getEmployee (organization.ts:147) |
| `employees.salary.read` | محجوز | getEmployeeSalaryHistory (organization.ts:164) |
| `expenses.admin` | محجوز | createAdminExpense (expenses.ts:164) |
| `expenses.decide` | قابل للمنح | createPayrollFinalPaySnapshots (payroll.ts:577) |
| `expenses.read` | قابل للمنح | listDeductions (expenses.ts:63) |
| `expenses.review` | قابل للمنح | listDeductions (expenses.ts:62)<br>decideDeduction (expenses.ts:125) |
| `extra_shifts.confirm` | قابل للمنح | createExtraShiftRequest (extra-shifts.ts:45)<br>confirmExtraShiftRequest (extra-shifts.ts:82) |
| `extra_shifts.manage` | قابل للمنح | decideExtraShiftRequest (extra-shifts.ts:114)<br>createExtraShiftCatalog (extra-shifts.ts:135)<br>addExtraShiftPrice (extra-shifts.ts:156) |
| `extra_shifts.read` | قابل للمنح | listExtraShiftRequests (extra-shifts.ts:197)<br>listExtraShiftCatalog (extra-shifts.ts:232) |
| `extra_shifts.request` | قابل للمنح | createExtraShiftRequest (extra-shifts.ts:45) |
| `final.attendance` | قابل للمنح | (module) (employee-changes.ts:33) |
| `final.expenses` | قابل للمنح | decideDeduction (expenses.ts:134) |
| `final.extra_shifts` | قابل للمنح | (module) (employee-changes.ts:34) |
| `final.leave` | قابل للمنح | (module) (employee-changes.ts:32) |
| `final.site_move` | قابل للمنح | (module) (employee-changes.ts:31) |
| `final.worktime` | قابل للمنح | (module) (employee-changes.ts:30) |
| `leave.decide` | قابل للمنح | decideWeeklyRest (weekly-rest.ts:69) |
| `leave.read` | قابل للمنح | listWeeklyRest (weekly-rest.ts:47) |
| `payroll.adjust` | محجوز | createSalaryHistory (salary-history.ts:27) |
| `payroll.approve` | محجوز | approvePayrollPeriod (payroll-approval.ts:92)<br>createPayrollFinalPaySnapshots (payroll.ts:532) |
| `payroll.calculate` | قابل للمنح | releasePayrollLock (admin-locks.ts:60)<br>freezePayrollRoster (payroll-roster.ts:27)<br>createPayrollPeriod (payroll.ts:38)<br>createPayrollSnapshots (payroll.ts:72)<br>createPayrollDayCalculations (payroll.ts:154) |
| `payroll.close` | محجوز | closePayrollPeriod (payroll-close.ts:29) |
| `payroll.read` | قابل للمنح | (module) (admin-locks.ts:29)<br>getDashboard (dashboard.ts:12)<br>listPayrollFinalPaySnapshots (payroll-approval.ts:39)<br>listPayrollRoster (payroll-roster.ts:63)<br>listPayrollPeriods (payroll.ts:63)<br>listPayrollDayCalculations (payroll.ts:348)<br>getPayrollReconciliation (payroll.ts:375)<br>payrollMonthReport (reports.ts:61) |
| `penalties.create` | قابل للمنح | listDeductions (expenses.ts:67)<br>createPenalty (penalties.ts:31)<br>listPenalties (penalties.ts:77)<br>listPenaltyRules (penalties.ts:125) |
| `penalties.decide` | قابل للمنح | createPayrollFinalPaySnapshots (payroll.ts:579)<br>decidePenalty (penalties.ts:105) |
| `penalties.manage` | قابل للمنح | createPenaltyRule (penalties.ts:135) |
| `penalties.read` | قابل للمنح | listDeductions (expenses.ts:68)<br>listPenalties (penalties.ts:78)<br>listPenaltyRules (penalties.ts:126) |
| `permissions.manage` | محجوز | saveFinalApprovalSetting (employee-changes.ts:51)<br>setUserPermissionOverride (permissions.ts:48) |
| `permissions.read` | قابل للمنح | listFinalApprovalSettings (employee-changes.ts:44)<br>listPermissionCatalog (permissions.ts:30)<br>listUserPermissions (permissions.ts:35) |
| `requests.add` | قابل للمنح | createExpense (expenses.ts:30)<br>requestWeeklyRest (weekly-rest.ts:17) |
| `self.attendance.read` | قابل للمنح | myAttendance (attendance.ts:258) |
| `self.payroll.read` | قابل للمنح | listDeductions (expenses.ts:60)<br>listDeductions (expenses.ts:65) |
| `self.view` | قابل للمنح | myPayslip (me.ts:38)<br>myMoney (me.ts:90) |
| `shifts.manage` | قابل للمنح | createShift (attendance.ts:124)<br>listShifts (attendance.ts:146)<br>assignShift (attendance.ts:151) |
| `sites.manage` | قابل للمنح | setSiteGeofence (attendance.ts:180)<br>saveSite (organization.ts:60) |
| `sites.read` | قابل للمنح | listSites (organization.ts:43) |
| `users.manage` | محجوز | mutateGeneralSupervisorAssignment (supervisor-assignments.ts:27)<br>createUser (users.ts:41)<br>updateUser (users.ts:59)<br>adminResetPassword (users.ts:109) |
| `users.read` | قابل للمنح | listGeneralSupervisorAssignments (supervisor-assignments.ts:16)<br>listUsers (users.ts:36) |
| `weekly_rest.manage` | قابل للمنح | cancelWeeklyRestDay (rest-days.ts:40)<br>restoreWeeklyRestDay (rest-days.ts:67)<br>(module) (weekly-rest-schedule.ts:18) |
