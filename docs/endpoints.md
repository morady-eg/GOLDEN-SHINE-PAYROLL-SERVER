# Endpoints

Every route the server answers, who may call it, and what it refuses. Generated from
`src/index.ts` and the first guard in each handler: run `node scripts/endpoints.mjs > docs/endpoints.md`
after adding a route so it never drifts.

`/health`, `/app/version`, `/auth/login`, `/auth/logout` and the password-reset pair are the only
routes that answer without a session; everything else answers `401 UNAUTHORIZED` first.

| Method | Path | Handler | Who may call it |
| --- | --- | --- | --- |
| GET | `/health` | `inline` | see handler |
| GET | `/app/version` | `getAppVersion` | see handler |
| POST | `/auth/login` | `login` | see handler |
| POST | `/auth/logout` | `logout` | see handler |
| POST | `/auth/password-reset/request` | `requestPasswordReset` | see handler |
| POST | `/auth/password-reset/complete` | `completePasswordReset` | see handler |
| GET | `/auth/me` | `inline` | see handler |
| POST | `/auth/change-password` | `changePassword` | see handler |
| POST | `/app/version/report` | `reportAppUpdate` | see handler |
| GET | `/app/releases` | `listAppReleases` | see handler |
| POST | `/app/releases` | `createAppRelease` | see handler |
| PATCH | `/app/releases/{id}` | `updateAppRelease` | see handler |
| GET | `/employees/{id}/salary-history` | `getEmployeeSalaryHistory` (organization.ts) | !["ops_manager","gm","deputy_accounts","employee"].includes(actor.role) |
| GET | `/employees/{id}` | `getEmployee` (organization.ts) | `employees.read` |
| GET | `/reports/attendance.pdf` | `attendanceReportPdf` (report-pdf.ts) | any signed-in session |
| GET | `/reports/attendance` | `attendanceReport` (reports.ts) | `attendance.read` |
| GET | `/reports/payroll/{month}` | `payrollMonthReport` (reports.ts) | `payroll.read` |
| GET | `/reports/employee/{id}` | `employeeReport` (reports.ts) | any signed-in session |
| GET | `/admin/locks` | `listPayrollLocks` (admin-locks.ts) | !(await canSee(env,actor)) |
| POST | `/admin/locks/unlock` | `releasePayrollLock` (admin-locks.ts) | role `ops_manager` + role `deputy_accounts` |
| POST | `/push/register` | `registerPushToken` (push.ts) | any signed-in session |
| POST | `/push/unregister` | `unregisterPushToken` (push.ts) | any signed-in session |
| GET | `/me/payslip/{month}` | `myPayslip` (me.ts) | any signed-in session |
| GET | `/me/money` | `myMoney` (me.ts) | any signed-in session |
| POST | `/admin/employees/{id}/photo` | `adminPhoto` (photos.ts) | role `ops_manager` |
| GET | `/notifications` | `listNotifications` (notifications.ts) | any signed-in session |
| POST | `/notifications/read-all` | `markAllNotificationsRead` (notifications.ts) | any signed-in session |
| POST | `/notifications/{id}/read` | `markNotificationRead` (notifications.ts) | any signed-in session |
| GET | `/admin/dashboard` | `getDashboard` (dashboard.ts) | !["ops_manager","gm","deputy_accounts"].includes(actor.role) |
| GET | `/auth/permissions` | `inline` | see handler |
| GET | `/employees` | `listEmployees` | see handler |
| GET | `/sites` | `listSites` (organization.ts) | `sites.read` |
| GET | `/jobs` | `listJobs` (organization.ts) | `employees.read` |
| GET | `/shifts` | `listShifts` (attendance.ts) | `shifts.manage` + `attendance.read` |
| POST | `/admin/shifts` | `createShift` (attendance.ts) | `shifts.manage` |
| POST | `/admin/shifts/update` | `createShift` (attendance.ts) | `shifts.manage` |
| POST | `/admin/shift-assignments` | `assignShift` (attendance.ts) | `shifts.manage` |
| POST | `/admin/sites/geofence` | `setSiteGeofence` (attendance.ts) | `sites.manage` |
| GET | `/admin/attendance/grace` | `getAttendanceGrace` (attendance.ts) | role `ops_manager` + `attendance.edit` |
| POST | `/admin/attendance/grace` | `setAttendanceGrace` (attendance.ts) | role `ops_manager` + `attendance.edit` |
| POST | `/attendance/punch` | `punch` (attendance.ts) | `attendance.punch` |
| POST | `/attendance/manual` | `manualAttendance` (attendance.ts) | role `ops_manager` + `attendance.edit` |
| POST | `/attendance/{id}/edit` | `editAttendance` (attendance.ts) | `attendance.edit` |
| GET | `/attendance/me` | `myAttendance` (attendance.ts) | `self.attendance.read` |
| GET | `/attendance/team` | `teamAttendance` (attendance.ts) | `attendance.read` |
| POST | `/attendance/review` | `reviewAttendance` (attendance.ts) | `attendance.review` |
| POST | `/leave/weekly-rest` | `requestWeeklyRest` (weekly-rest.ts) | `requests.add` |
| GET | `/leave/mine` | `listWeeklyRest` (weekly-rest.ts) | `leave.read` |
| POST | `/leave/weekly-rest/review` | `decideWeeklyRest` (weekly-rest.ts) | role `ops_manager` + `leave.decide` |
| GET | `/admin/employee-weekly-rest` | `listEmployeeWeeklyRest` (weekly-rest-schedule.ts) | role `ops_manager` |
| POST | `/admin/employee-weekly-rest` | `setEmployeeWeeklyRest` (weekly-rest-schedule.ts) | role `ops_manager` |
| POST | `/admin/employee-weekly-rest/delete` | `deleteEmployeeWeeklyRest` (weekly-rest-schedule.ts) | role `ops_manager` |
| POST | `/rest-days/{id}/cancel` | `cancelWeeklyRestDay` (rest-days.ts) | role `ops_manager` |
| POST | `/rest-days/{id}/restore` | `restoreWeeklyRestDay` (rest-days.ts) | role `ops_manager` |
| POST | `/admin/employee-salaries` | `createSalaryHistory` | see handler |
| GET | `/admin/payroll-periods` | `listPayrollPeriods` | see handler |
| POST | `/admin/payroll-periods` | `createPayrollPeriod` | see handler |
| POST | `/admin/payroll-periods/roster` | `freezePayrollRoster` | see handler |
| GET | `/admin/payroll-periods/roster` | `listPayrollRoster` | see handler |
| POST | `/admin/payroll-periods/snapshots` | `createPayrollSnapshots` | see handler |
| POST | `/admin/payroll-periods/calculate` | `createPayrollDayCalculations` | see handler |
| GET | `/admin/payroll-periods/final-pay` | `listPayrollFinalPaySnapshots` | see handler |
| POST | `/admin/payroll-periods/final-pay` | `createPayrollFinalPaySnapshots` | see handler |
| POST | `/admin/payroll-periods/approve` | `approvePayrollPeriod` | see handler |
| POST | `/admin/payroll-periods/close` | `closePayrollPeriod` | see handler |
| GET | `/admin/payroll-periods/calculations` | `listPayrollDayCalculations` | see handler |
| GET | `/admin/payroll-periods/reconciliation` | `getPayrollReconciliation` | see handler |
| GET | `/finance/deductions` | `listDeductions` | see handler |
| POST | `/finance/extra-shifts` | `createExtraShiftRequest` | see handler |
| POST | `/finance/extra-shifts/confirm` | `confirmExtraShiftRequest` | see handler |
| POST | `/finance/extra-shifts/decision` | `decideExtraShiftRequest` | see handler |
| GET | `/finance/extra-shifts` | `listExtraShiftRequests` | see handler |
| GET | `/finance/extra-shifts/catalog` | `listExtraShiftCatalog` | see handler |
| POST | `/admin/extra-shifts/catalog` | `createExtraShiftCatalog` | see handler |
| POST | `/admin/extra-shifts/prices` | `addExtraShiftPrice` | see handler |
| POST | `/admin/bonuses` | `createBonusAward` | see handler |
| GET | `/finance/bonuses` | `listBonusAwards` | see handler |
| POST | `/finance/expenses` | `createExpense` | see handler |
| POST | `/admin/expenses` | `createAdminExpense` | see handler |
| POST | `/finance/deductions/decision` | `decideDeduction` | see handler |
| GET | `/finance/penalties` | `listPenalties` | see handler |
| GET | `/finance/penalty-rules` | `listPenaltyRules` | see handler |
| POST | `/admin/penalty-rules` | `createPenaltyRule` | see handler |
| POST | `/finance/penalties` | `createPenalty` | see handler |
| POST | `/finance/penalties/decision` | `decidePenalty` | see handler |
| POST | `/admin/sites` | `saveSite` (organization.ts) | `sites.manage` |
| POST | `/admin/sites/update` | `saveSite` (organization.ts) | `sites.manage` |
| POST | `/admin/jobs` | `saveJob` (organization.ts) | `employees.manage` |
| POST | `/admin/jobs/update` | `saveJob` (organization.ts) | `employees.manage` |
| POST | `/admin/employees` | `saveEmployee` (organization.ts) | `employees.manage` |
| POST | `/admin/employees/update` | `saveEmployee` (organization.ts) | `employees.manage` |
| GET | `/finance/audit` | `listAuditEvents` | see handler |
| GET | `/admin/permissions/catalog` | `listPermissionCatalog` | see handler |
| GET | `/admin/users/permissions` | `listUserPermissions` | see handler |
| POST | `/admin/permissions/override` | `setUserPermissionOverride` | see handler |
| GET | `/admin/general-supervisor-assignments` | `listGeneralSupervisorAssignments` (supervisor-assignments.ts) | role `ops_manager` |
| POST | `/admin/general-supervisor-assignments` | `mutateGeneralSupervisorAssignment` (supervisor-assignments.ts) | role `ops_manager` |
| GET | `/admin/users` | `listUsers` (users.ts) | any signed-in session |
| POST | `/admin/users` | `createUser` (users.ts) | any signed-in session |
| POST | `/admin/users/update` | `updateUser` (users.ts) | any signed-in session |
| GET | `/admin/devices` | `listDevices` | see handler |
| POST | `/admin/devices/decision` | `decideDevice` | see handler |

## Errors the Group A-D slices add

These are the codes each route actually returns, checked against the handlers. The database can
refuse a write after the handler has decided to allow it; when it does, the route answers
`500 INTERNAL_ERROR` with a request id and the reason is in the Worker log, not in the response.

- `403 FORBIDDEN` when the role or the permission does not cover the route.
- `POST /admin/locks/unlock`: `404 LOCK_NOT_FOUND`, `409 LOCK_ACTIVE` (lease still running),
  `409 LOCK_COMPLETED`, `409 LOCK_ALREADY_RELEASED`, `409 LOCK_NOT_RELEASED`, `400 INVALID_LOCK`,
  `400 INVALID_BODY`.
- `POST /attendance/{id}/edit`: `404 NOT_FOUND`, `403 FORBIDDEN`, `403 SELF_APPROVAL_FORBIDDEN`,
  `403 REVIEWED_ROW_OPS_ONLY` (a supervisor on a day that has already been reviewed),
  `409 PERIOD_NOT_OPEN`, `409 ALREADY_CALCULATED`, `409 CONCURRENT_EDIT`, `409 CLOCK_IN_REQUIRED`,
  `400 REASON_REQUIRED`, `400 NO_CHANGE`, `400 INVALID_STATUS`, `400 INVALID_TIMESTAMP`,
  `400 INVALID_PUNCH_ORDER`.
- `POST /rest-days/{id}/cancel` and `/restore`: `403 FORBIDDEN`, `404 SCHEDULE_NOT_FOUND`,
  `409 ALREADY_CANCELLED`, `409 NOT_CANCELLED`, `409 CONCURRENT_CANCELLATION`,
  `409 CONCURRENT_RESTORE`, `409 MONTH_CALCULATED_OR_CLOSED`, `400 REASON_REQUIRED`,
  `400 INVALID_SCHEDULE`, `400 INVALID_BODY`.
- `GET /me/payslip/{month}` and `GET /me/money`: `403 NOT_AN_EMPLOYEE` for a user with no employee
  record, `403 FORBIDDEN` when the request names another employee, `400 INVALID_MONTH`.
- `POST /push/register` and `/unregister`: `400 INVALID_BODY`, `400 INVALID_REGISTRATION`,
  `404 DEVICE_NOT_FOUND`, `403 FORBIDDEN` for another user's device, `409 REGISTRATION_CONFLICT`.
- `/me/photo` and `POST /admin/employees/{id}/photo`: `415 UNSUPPORTED_IMAGE_TYPE` (the bytes are
  sniffed, not the header), `413 PHOTO_TOO_LARGE`, `400 PHOTO_REQUIRED`, `404 PHOTO_NOT_FOUND`,
  `403 FORBIDDEN`, `503 PHOTO_STORAGE_NOT_BOUND` when the PHOTOS namespace is not bound.
- `GET /admin/locks`: `400 INVALID_STATUS`.
- `GET /admin/attendance/grace`: `400 INVALID_DATE`.
- `GET /reports/attendance.pdf`: same data and the same errors as `GET /reports/attendance`.

Note the two different names, because they are two different routes: the attendance edit answers
`PERIOD_NOT_OPEN` and `ALREADY_CALCULATED`, while the rest-day routes answer
`MONTH_CALCULATED_OR_CLOSED`. Neither is a rename of the other.
