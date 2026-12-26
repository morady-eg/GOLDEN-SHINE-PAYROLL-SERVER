# Endpoints

Every route the server answers: who may call it, what it reads off the request, and what it
refuses with. Generated from the route table in `src/index.ts` and the handlers in `src/`: run
`node scripts/endpoints.mjs > docs/endpoints.md` after adding a route. `tests/endpoints-doc.test.mjs`
fails when this file and the code disagree, so it cannot drift.

`Who` comes from the handler's first permission guard, and from where the route sits in the
router: `password-change` means the route is reachable while a forced password change is still
pending, `ops-tail` means the router already refused everyone but `ops_manager` before the
handler ran. `Reads` lists the body or query fields the handler touches. `Refuses` lists the
error codes the handler returns itself; `401 UNAUTHORIZED` (no session), `403 FORBIDDEN`
(permission) and `500 INTERNAL_ERROR` (an unhandled failure, with a request id) are common to
every route below the session check and are not repeated in each row.

| Method | Path | Handler | Who | Reads | Refuses |
| --- | --- | --- | --- | --- | --- |
| GET | `/health` | `inline` | anyone, no session | — | — |
| GET | `/app/version` | `getAppVersion` (app-releases.ts) | anyone, no session | `app` `version_code` | `APP_VERSION_UNAVAILABLE` `INVALID_APP_VERSION_QUERY` |
| POST | `/auth/login` | `login` (identity.ts) | anyone, no session | — | `AUTH_UNAVAILABLE` `DEVICE_BLOCKED` `DEVICE_PENDING_APPROVAL` `DEVICE_REMOVED` `INVALID_CREDENTIALS` `INVALID_REQUEST` `RATE_LIMITED` |
| POST | `/auth/logout` | `logout` (identity.ts) | anyone, no session | — | `UNAUTHORIZED` |
| POST | `/auth/password-reset/request` | `requestPasswordReset` (identity.ts) | anyone, no session | — | `INVALID_REQUEST` `RATE_LIMITED` |
| POST | `/auth/password-reset/complete` | `completePasswordReset` (identity.ts) | anyone, no session | — | `CONCURRENT_UPDATE` `INVALID_REQUEST` `PASSWORD_POLICY` `RESET_CODE_EXPIRED` `RESET_CODE_INVALID` `RESET_NOT_AVAILABLE` |
| GET | `/auth/me` | `inline` | any signed-in session | — | — |
| POST | `/auth/change-password` | `changePassword` (identity.ts) | any signed-in session | — | `AUTH_UNAVAILABLE` `CONCURRENT_UPDATE` `INVALID_CREDENTIALS` `INVALID_REQUEST` `PASSWORD_POLICY` `PASSWORD_REUSE` `UNAUTHORIZED` |
| POST | `/app/version/report` | `reportAppUpdate` (app-releases.ts) | `employee` | `app` `device_id` `version_code` `version_name` | `APP_UPDATE_REPORT_FAILED` `FORBIDDEN` `INVALID_REQUEST` |
| GET | `/app/releases` | `listAppReleases` (app-releases.ts) | `!(await loadPermissions(env,actor)).includes("app.releases")` | `app` | `FORBIDDEN` `INVALID_APP_VERSION_QUERY` |
| POST | `/app/releases` | `createAppRelease` (app-releases.ts) | `!(await loadPermissions(env,actor)).includes("app.releases")` | `apk_url` `app` `mandatory_at` `notes` `required` `sha256` `version_code` `version_name` | `APP_RELEASE_CONFLICT` `APP_RELEASE_CREATE_FAILED` `FORBIDDEN` `INVALID_RELEASE` `INVALID_REQUEST` |
| PATCH | `/app/releases/{id}` | `updateAppRelease` (app-releases.ts) | `!(await loadPermissions(env,actor)).includes("app.releases")` | `mandatory_at` `notes` `required` | `APP_RELEASE_UPDATE_FAILED` `FORBIDDEN` `INVALID_RELEASE` `INVALID_REQUEST` `NOT_FOUND` |
| GET | `/employees/{id}/salary-history` | `getEmployeeSalaryHistory` (organization.ts) | `employees.salary.read` | — | `FORBIDDEN` `INVALID_EMPLOYEE` |
| GET | `/employees/{id}` | `getEmployee` (organization.ts) | his own record, or `employees.read` | — | `EMPLOYEE_NOT_FOUND` `FORBIDDEN` `INVALID_EMPLOYEE` |
| GET | `/reports/attendance.pdf` | `attendanceReportPdf` (report-pdf.ts) | any signed-in session | — | `EMPLOYEE_ID_REQUIRED` `FORBIDDEN` `INVALID_DATE_RANGE` `INVALID_EMPLOYEE` |
| GET | `/reports/attendance` | `attendanceReport` (reports.ts) | `attendance.read` | `employee_id` `from` `to` | `EMPLOYEE_ID_REQUIRED` `FORBIDDEN` `INVALID_DATE_RANGE` `INVALID_EMPLOYEE` |
| GET | `/reports/payroll/{month}` | `payrollMonthReport` (reports.ts) | `payroll.read` | — | `FORBIDDEN` `INVALID_MONTH` `PAYROLL_PERIOD_NOT_FOUND` |
| GET | `/reports/employee/{id}` | `employeeReport` (reports.ts) | his own record, or `ops_manager` or `gm` or `deputy_accounts` or `general_supervisor` | — | `EMPLOYEE_NOT_FOUND` `FORBIDDEN` `INVALID_EMPLOYEE` |
| GET | `/admin/locks` | `listPayrollLocks` (admin-locks.ts) | the roles `canSee` allows | `status` | `FORBIDDEN` `INVALID_STATUS` |
| POST | `/admin/locks/unlock` | `releasePayrollLock` (admin-locks.ts) | `!(await loadPermissions(env,actor)).includes("payroll.calculate")` | — | `FORBIDDEN` `INVALID_BODY` `INVALID_LOCK` `LOCK_ACTIVE` `LOCK_ALREADY_RELEASED` `LOCK_COMPLETED` `LOCK_NOT_FOUND` `LOCK_NOT_RELEASED` |
| POST | `/push/register` | `registerPushToken` (push.ts) | any signed-in session | `device_id` `platform` `token` | `DEVICE_NOT_FOUND` `FORBIDDEN` `INVALID_BODY` `INVALID_REGISTRATION` `REGISTRATION_CONFLICT` |
| POST | `/push/unregister` | `unregisterPushToken` (push.ts) | any signed-in session | `device_id` | `INVALID_BODY` `INVALID_REGISTRATION` |
| GET | `/me/payslip/{month}` | `myPayslip` (me.ts) | `!(await loadPermissions(env,actor)).includes("self.view")` | `employee_id` | `FORBIDDEN` `INVALID_MONTH` `NOT_AN_EMPLOYEE` |
| GET | `/me/money` | `myMoney` (me.ts) | `!(await loadPermissions(env,actor)).includes("self.view")` | — | `FORBIDDEN` `NOT_AN_EMPLOYEE` |
| GET | `/me/devices` | `listMyDevices` (devices.ts) | any signed-in session | — | — |
| DELETE | `/me/devices/{id}` | `removeMyDevice` (devices.ts) | any signed-in session | — | `ALREADY_REMOVED` `CURRENT_DEVICE` `NOT_FOUND` |
| POST | `/app/log` | `createAppLog` (app-logs.ts) | any signed-in session | `app_version` `context` `device_fingerprint` `level` `message` `stack` | `INVALID_REQUEST` |
| GET | `/admin/app-logs` | `listAppLogs` (app-logs.ts) | `!(await loadPermissions(env,actor)).includes("app.errors.read")` | `level` `limit` | `FORBIDDEN` `INVALID_FILTER` |
| GET | `/me/photo` | `myPhoto` (photos.ts) | any signed-in session | — | `NOT_AN_EMPLOYEE` `PHOTO_NOT_FOUND` `PHOTO_REQUIRED` `PHOTO_STORAGE_NOT_BOUND` `PHOTO_TOO_LARGE` `UNSUPPORTED_IMAGE_TYPE` |
| POST | `/me/photo` | `myPhoto` (photos.ts) | any signed-in session | — | `NOT_AN_EMPLOYEE` `PHOTO_NOT_FOUND` `PHOTO_REQUIRED` `PHOTO_STORAGE_NOT_BOUND` `PHOTO_TOO_LARGE` `UNSUPPORTED_IMAGE_TYPE` |
| DELETE | `/me/photo` | `myPhoto` (photos.ts) | any signed-in session | — | `NOT_AN_EMPLOYEE` `PHOTO_NOT_FOUND` `PHOTO_REQUIRED` `PHOTO_STORAGE_NOT_BOUND` `PHOTO_TOO_LARGE` `UNSUPPORTED_IMAGE_TYPE` |
| POST | `/admin/employees/{id}/photo` | `adminPhoto` (photos.ts) | `!(await loadPermissions(env,actor)).includes("employees.manage")` | — | `EMPLOYEE_NOT_FOUND` `FORBIDDEN` `PHOTO_REQUIRED` `PHOTO_STORAGE_NOT_BOUND` `PHOTO_TOO_LARGE` `UNSUPPORTED_IMAGE_TYPE` |
| GET | `/notifications` | `listNotifications` (notifications.ts) | any signed-in session | `limit` `unread` | `INVALID_FILTER` |
| POST | `/notifications/read-all` | `markAllNotificationsRead` (notifications.ts) | any signed-in session | — | — |
| POST | `/notifications/{id}/read` | `markNotificationRead` (notifications.ts) | any signed-in session | — | `INVALID_NOTIFICATION` `NOT_FOUND` |
| GET | `/admin/dashboard` | `getDashboard` (dashboard.ts) | `ops_manager` or `gm` or `deputy_accounts` | — | `FORBIDDEN` |
| GET | `/auth/permissions` | `inline` | any signed-in session | — | — |
| GET | `/employees` | `listEmployees` (employees.ts) | any signed-in session + reachable mid password change | `limit` `offset` `q` `site_id` | — |
| GET | `/sites` | `listSites` (organization.ts) | `sites.read` + reachable mid password change | — | `FORBIDDEN` |
| GET | `/jobs` | `listJobs` (organization.ts) | `employees.read` + reachable mid password change | — | `FORBIDDEN` |
| GET | `/shifts` | `listShifts` (attendance.ts) | `shifts.manage` + `attendance.read` + reachable mid password change | — | `FORBIDDEN` |
| POST | `/admin/shifts` | `createShift` (attendance.ts) | `shifts.manage` + reachable mid password change | `code` `end_time` `grace_minutes` `is_active` `name` `shift_id` `start_time` | `CONCURRENT_UPDATE` `FORBIDDEN` `INVALID_REQUEST` `NOT_FOUND` `SHIFT_CONFLICT` |
| POST | `/admin/shifts/update` | `createShift` (attendance.ts) | `shifts.manage` + reachable mid password change | `code` `end_time` `grace_minutes` `is_active` `name` `shift_id` `start_time` | `CONCURRENT_UPDATE` `FORBIDDEN` `INVALID_REQUEST` `NOT_FOUND` `SHIFT_CONFLICT` |
| POST | `/admin/shift-assignments` | `assignShift` (attendance.ts) | `shifts.manage` + reachable mid password change | `effective_from` `effective_to` `employee_id` `shift_id` | `FORBIDDEN` `INVALID_EMPLOYEE_OR_SHIFT` `INVALID_REQUEST` `SHIFT_ASSIGNMENT_CONFLICT` |
| POST | `/admin/sites/geofence` | `setSiteGeofence` (attendance.ts) | `sites.manage` + reachable mid password change | `geofence_radius_m` `latitude` `longitude` `site_id` `timezone` | `CONCURRENT_UPDATE` `FORBIDDEN` `INVALID_REQUEST` `INVALID_TIMEZONE` `NOT_FOUND` |
| POST | `/admin/employee-changes` | `requestEmployeeChange` (employee-changes.ts) | `!(await perms(env,actor)).includes("attendance.edit")` + reachable mid password change | `effective_from` `employee_id` `kind` `reason` `to_shift_id` `to_site_id` | `EMPLOYEE_CHANGE_CONFLICT` `EMPLOYEE_NOT_ACTIVE` `EMPLOYEE_NOT_FOUND` `FORBIDDEN` `INACTIVE_OR_MISSING_REFERENCE` `INVALID_REQUEST` `SITE_UNCHANGED` |
| POST | `/admin/employee-changes/decide` | `decideEmployeeChange` (employee-changes.ts) | `employees.manage`, or the final-approval key for the request kind with its switch on + reachable mid password change | `decision` `reason` `request_id` | `CONCURRENT_DECISION` `EMPLOYEE_CHANGE_CONFLICT` `FORBIDDEN` `INVALID_REQUEST` `INVALID_STATE` `NOT_FOUND` `SELF_APPROVAL_FORBIDDEN` |
| GET | `/admin/employee-changes` | `listEmployeeChanges` (employee-changes.ts) | `!(await perms(env,actor)).includes("attendance.read")` + reachable mid password change | `status` | `FORBIDDEN` `INVALID_REQUEST` |
| GET | `/admin/final-approvals` | `listFinalApprovalSettings` (employee-changes.ts) | `!(await perms(env,actor)).includes("permissions.read")` + reachable mid password change | — | `FORBIDDEN` |
| POST | `/admin/final-approvals` | `saveFinalApprovalSetting` (employee-changes.ts) | `!(await perms(env,actor)).includes("permissions.manage")` + reachable mid password change | `enabled` `kind` `reason` | `FORBIDDEN` `INVALID_REQUEST` `NOT_FOUND` |
| GET | `/admin/attendance/grace` | `getAttendanceGrace` (attendance.ts) | `attendance.rules.read` + reachable mid password change | `as_of` | `FORBIDDEN` `INVALID_DATE` |
| POST | `/admin/attendance/grace` | `setAttendanceGrace` (attendance.ts) | `attendance.edit` + reachable mid password change | `effective_from` `grace_minutes` `scope` `site_id` | `FORBIDDEN` `GRACE_SETTING_FAILED` `INVALID_REQUEST` |
| GET | `/admin/attendance/lateness` | `getLatenessSettings` (lateness-settings.ts) | `attendance.read` + reachable mid password change | — | `FORBIDDEN` `LATENESS_SETTINGS_MISSING` |
| POST | `/admin/attendance/lateness` | `saveLatenessSettings` (lateness-settings.ts) | `attendance.rules` + reachable mid password change | — | `CONCURRENT_SETTINGS_UPDATE` `FORBIDDEN` `INVALID_BANDS` `INVALID_BODY` `INVALID_ENABLED` `INVALID_GRACE` `INVALID_VALUE` `LATENESS_SETTINGS_MISSING` `LATENESS_SETTINGS_WRITE_FAILED` `REASON_REQUIRED` |
| GET | `/attendance/preview` | `punchPreview` (attendance.ts) | `attendance.punch` + reachable mid password change | `accuracy_m` `lat` `lon` | `EMPLOYEE_INACTIVE` `EMPLOYEE_LINK_REQUIRED` `FORBIDDEN` `INVALID_LOCATION` `NO_SHIFT_AVAILABLE` `OUTSIDE_COMPANY_SITES` `SITE_TIMEZONE_INVALID` |
| POST | `/attendance/punch` | `punch` (attendance.ts) | `attendance.punch` + reachable mid password change | `accuracy_m` `idempotency_key` `latitude` `longitude` | `ALREADY_CLOCKED_OUT` `ATTENDANCE_REJECTED_CONTACT_SUPERVISOR` `CONCURRENT_PUNCH` `DUPLICATE_OR_INVALID_PUNCH` `DUPLICATE_PUNCH` `EMPLOYEE_INACTIVE` `EMPLOYEE_LINK_REQUIRED` `FORBIDDEN` `IDEMPOTENCY_KEY_REUSED` `IDEMPOTENCY_RESULT_INVALID` `INVALID_LOCATION` `INVALID_PUNCH_ORDER` `INVALID_REQUEST` `NO_SHIFT_AVAILABLE` `OUTSIDE_COMPANY_SITES` `REQUEST_IN_PROGRESS` `SHIFT_NOT_ASSIGNED_FOR_WORK_DATE` `SITE_TIMEZONE_INVALID` |
| POST | `/attendance/manual` | `manualAttendance` (attendance.ts) | `attendance.edit` + reachable mid password change | `employee_ids` `from_date` `note` `to_date` | `FORBIDDEN` `INVALID_REQUEST` `MANUAL_ATTENDANCE_CONFLICT` `RANGE_TOO_LARGE` |
| POST | `/attendance/{id}/edit` | `editAttendance` (attendance.ts) | `attendance.edit` + reachable mid password change | `clock_in_at` `clock_out_at` `reason` `status` | `ALREADY_CALCULATED` `CLOCK_IN_REQUIRED` `CLOCK_OUT_REQUIRED` `CONCURRENT_EDIT` `FORBIDDEN` `INVALID_PUNCH_TIMES` `INVALID_REQUEST` `INVALID_STATUS` `INVALID_TIMESTAMP` `NOT_FOUND` `NO_CHANGE` `PERIOD_NOT_OPEN` `REASON_REQUIRED` `REVIEWED_ROW_OPS_ONLY` `SELF_APPROVAL_FORBIDDEN` `SITE_TIMEZONE_INVALID` |
| GET | `/attendance/me` | `myAttendance` (attendance.ts) | his own record, or `self.attendance.read` + reachable mid password change | `month` | `FORBIDDEN` `INVALID_MONTH` `LATENESS_SETTINGS_INVALID` |
| POST | `/attendance/{id}/objection` | `createObjection` (objections.ts) | `!(await loadPermissions(env,actor)).includes("self.attendance.read")` + reachable mid password change | `idempotency_key` `punch_id` `reason` | `FORBIDDEN` `INVALID_REQUEST` `MONTH_CLOSED` `NOT_AN_EMPLOYEE` `NOT_FOUND` `OBJECTION_ALREADY_OPEN` `OBJECTION_REJECTED` |
| GET | `/me/objections` | `listMyObjections` (objections.ts) | `!(await loadPermissions(env,actor)).includes("self.attendance.read")` + reachable mid password change | — | `FORBIDDEN` |
| POST | `/attendance/objections/decision` | `decideObjection` (objections.ts) | `!(await loadPermissions(env,actor)).includes("attendance.review")` + reachable mid password change | `decision` `id` `objection_id` `reason` `work_date` | `CONCURRENT_DECISION` `FORBIDDEN` `INVALID_REQUEST` `MONTH_CLOSED` `NOT_FOUND` `SELF_APPROVAL_FORBIDDEN` |
| GET | `/admin/objections` | `listObjections` (objections.ts) | `!(await loadPermissions(env,actor)).includes("attendance.review")` + reachable mid password change | `from` `limit` `status` `to` | `FORBIDDEN` `INVALID_DATE_RANGE` `INVALID_FILTER` |
| GET | `/settings` | `getSettings` (settings.ts) | `!(await loadPermissions(env,actor)).includes("permissions.read")` + reachable mid password change | — | `FORBIDDEN` |
| PATCH | `/settings` | `patchSetting` (settings.ts) | `!(await loadPermissions(env,actor)).includes("permissions.manage")` + reachable mid password change | `key` `reason` `value` | `FORBIDDEN` `INVALID_REQUEST` |
| GET | `/attendance/team` | `teamAttendance` (attendance.ts) | `attendance.read` + reachable mid password change | `from` `to` | `FORBIDDEN` `INVALID_DATE_RANGE` |
| POST | `/attendance/review` | `reviewAttendance` (attendance.ts) | `attendance.review` + reachable mid password change | `attendance_id` `decision` `reason` | `CLOCK_IN_REQUIRED` `CONCURRENT_REVIEW` `FORBIDDEN` `INVALID_REQUEST` `INVALID_STATE` `NOT_FOUND` `REASON_REQUIRED` `SELF_APPROVAL_FORBIDDEN` `SUPERVISOR_IDENTITY_REQUIRED` |
| POST | `/leave/weekly-rest` | `requestWeeklyRest` (weekly-rest.ts) | `requests.add` + reachable mid password change | `employee_id` `rest_date` `week_start` `weekday` | `EMPLOYEE_LINK_REQUIRED` `EMPLOYEE_NOT_ACTIVE` `FORBIDDEN` `INVALID_EMPLOYEE` `INVALID_REQUEST` `INVALID_REST_DATE` `INVALID_WEEKDAY` `INVALID_WEEK_START` `REST_DATE_OUTSIDE_MONTH` `REST_DATE_PASSED` `REST_REQUEST_CONFLICT` `SELF_APPROVAL_FORBIDDEN` `SUPERVISOR_IDENTITY_REQUIRED` `WEEK_START_NOT_MONDAY` |
| GET | `/leave/mine` | `listWeeklyRest` (weekly-rest.ts) | `leave.read` + reachable mid password change | `from` `month` `to` | `FORBIDDEN` `INVALID_DATE_RANGE` `INVALID_MONTH` |
| GET | `/leave/team` | `listWeeklyRest` (weekly-rest.ts) | `leave.read` + reachable mid password change | `from` `month` `to` | `FORBIDDEN` `INVALID_DATE_RANGE` `INVALID_MONTH` |
| POST | `/leave/weekly-rest/review` | `decideWeeklyRest` (weekly-rest.ts) | `leave.decide` + reachable mid password change | `decision` `reason` `request_id` | `CONCURRENT_DECISION` `FORBIDDEN` `INVALID_REQUEST` `INVALID_STATE` `NOT_FOUND` `REST_DATE_PASSED` `SELF_APPROVAL_FORBIDDEN` `WEEKLY_REST_ALREADY_APPROVED` `WEEKLY_REST_DECISION_CONFLICT` |
| GET | `/admin/employee-weekly-rest` | `listEmployeeWeeklyRest` (weekly-rest-schedule.ts) | `!(await permitted(env,actor))` + reachable mid password change | `employee_id` | `EMPLOYEE_NOT_FOUND` `FORBIDDEN` `INVALID_EMPLOYEE` |
| POST | `/admin/employee-weekly-rest` | `setEmployeeWeeklyRest` (weekly-rest-schedule.ts) | `!(await permitted(env,actor))` + reachable mid password change | `day_of_week` `effective_from` `employee_id` `idempotency_key` | `ACTIVE_EMPLOYEE_WITH_HIRE_DATE_REQUIRED` `EFFECTIVE_DATE_BEFORE_HIRE` `EMPLOYEE_NOT_FOUND` `FORBIDDEN` `IDEMPOTENCY_KEY_REUSED` `IDEMPOTENCY_RESULT_INVALID` `INVALID_REQUEST` `PAST_SCHEDULE_CHANGE_FORBIDDEN` `REQUEST_IN_PROGRESS` `SAME_WEEKLY_REST_DAY` `SCHEDULE_MUST_BE_CHRONOLOGICAL` `SCHEDULE_WOULD_REWRITE_ATTENDANCE_OR_REST` `SCHEDULE_WOULD_REWRITE_PAYROLL_SNAPSHOT` `WEEKLY_REST_SCHEDULE_CONFLICT` |
| POST | `/admin/employee-weekly-rest/delete` | `deleteEmployeeWeeklyRest` (weekly-rest-schedule.ts) | `!(await permitted(env,actor))` + reachable mid password change | `idempotency_key` `schedule_id` | `FORBIDDEN` `IDEMPOTENCY_KEY_REUSED` `IDEMPOTENCY_RESULT_INVALID` `INVALID_REQUEST` `REQUEST_IN_PROGRESS` `WEEKLY_REST_SCHEDULE_CONFLICT` `WEEKLY_REST_SCHEDULE_HAS_RECORDED_REST_DAY` `WEEKLY_REST_SCHEDULE_NOT_FIRST_OR_FUTURE` `WEEKLY_REST_SCHEDULE_NOT_FOUND` `WEEKLY_REST_SCHEDULE_REFERENCED_BY_PAYROLL_SNAPSHOT` |
| POST | `/rest-days/{id}/cancel` | `cancelWeeklyRestDay` (rest-days.ts) | `!(await loadPermissions(env,actor)).includes("weekly_rest.manage")` + reachable mid password change | `reason` | `ALREADY_CANCELLED` `CONCURRENT_CANCELLATION` `FORBIDDEN` `INVALID_BODY` `INVALID_SCHEDULE` `MONTH_CALCULATED_OR_CLOSED` `REASON_REQUIRED` `SCHEDULE_NOT_FOUND` |
| POST | `/rest-days/{id}/restore` | `restoreWeeklyRestDay` (rest-days.ts) | `!(await loadPermissions(env,actor)).includes("weekly_rest.manage")` + reachable mid password change | `reason` | `CONCURRENT_RESTORE` `FORBIDDEN` `INVALID_BODY` `INVALID_SCHEDULE` `MONTH_CALCULATED_OR_CLOSED` `NOT_CANCELLED` `REASON_REQUIRED` `SCHEDULE_NOT_FOUND` |
| POST | `/admin/employee-salaries` | `createSalaryHistory` (salary-history.ts) | `!(await loadPermissions(env,actor)).includes("payroll.adjust")` + reachable mid password change | `effective_from` `employee_id` `idempotency_key` `monthly_salary_piasters` | `ACTIVE_EMPLOYEE_NOT_FOUND` `EMPLOYEE_HIRE_DATE_REQUIRED` `FORBIDDEN` `IDEMPOTENCY_KEY_REUSED` `IDEMPOTENCY_RESULT_INVALID` `INVALID_REQUEST` `REQUEST_IN_PROGRESS` `SALARY_EFFECTIVE_BEFORE_HIRE_DATE` `SALARY_EFFECTIVE_DATE_IN_PAST` `SALARY_EFFECTIVE_DATE_NOT_MONOTONIC` `SALARY_HISTORY_CREATE_CONFLICT` |
| GET | `/admin/payroll-periods` | `listPayrollPeriods` (payroll.ts) | `payroll.read` + reachable mid password change | `limit` `month` `status` | `FORBIDDEN` `INVALID_FILTER` |
| POST | `/admin/payroll-periods` | `createPayrollPeriod` (payroll.ts) | `payroll.calculate` + reachable mid password change | `idempotency_key` `month_key` | `FORBIDDEN` `IDEMPOTENCY_KEY_REUSED` `IDEMPOTENCY_RESULT_INVALID` `INVALID_REQUEST` `PAYROLL_PERIOD_CREATE_CONFLICT` `REQUEST_IN_PROGRESS` |
| POST | `/admin/payroll-periods/roster` | `freezePayrollRoster` (payroll-roster.ts) | `payroll.calculate` + reachable mid password change | `idempotency_key` `period_id` | `EMPLOYEE_SERVICE_DATES_REQUIRED` `FORBIDDEN` `IDEMPOTENCY_KEY_REUSED` `IDEMPOTENCY_RESULT_INVALID` `INVALID_REQUEST` `PAYROLL_PERIOD_CLOSED` `PAYROLL_PERIOD_NOT_FOUND` `PAYROLL_ROSTER_ALREADY_FROZEN` `PAYROLL_ROSTER_FREEZE_CONFLICT` `REQUEST_IN_PROGRESS` |
| GET | `/admin/payroll-periods/roster` | `listPayrollRoster` (payroll-roster.ts) | `payroll.read` + reachable mid password change | `after_employee_id` `limit` `period_id` | `FORBIDDEN` `INVALID_FILTER` `PAYROLL_PERIOD_NOT_FOUND` |
| POST | `/admin/payroll-periods/snapshots` | `createPayrollSnapshots` (payroll.ts) | `payroll.calculate` + reachable mid password change | `employee_ids` `idempotency_key` `period_id` | `EMPLOYEE_HIRE_DATE_REQUIRED` `EMPLOYEE_NOT_ELIGIBLE_FOR_PERIOD` `EMPLOYEE_NOT_FOUND` `FORBIDDEN` `IDEMPOTENCY_KEY_REUSED` `IDEMPOTENCY_RESULT_INVALID` `INVALID_REQUEST` `PAYROLL_EMPLOYEE_NOT_IN_FROZEN_ROSTER` `PAYROLL_PERIOD_CLOSED` `PAYROLL_PERIOD_NOT_FOUND` `PAYROLL_ROSTER_REQUIRED` `PAYROLL_SALARY_PRORATION_RULE_REQUIRED` `PAYROLL_SNAPSHOT_ALREADY_EXISTS` `PAYROLL_SNAPSHOT_CREATE_CONFLICT` `PAYROLL_WEEKLY_REST_SCHEDULE_REQUIRED` `REQUEST_IN_PROGRESS` `SALARY_HISTORY_NOT_FOUND` |
| POST | `/admin/payroll-periods/calculate` | `createPayrollDayCalculations` (payroll.ts) | `payroll.calculate` + reachable mid password change | `employee_ids` `idempotency_key` `period_id` | `EMPLOYEE_HIRE_DATE_REQUIRED` `FORBIDDEN` `IDEMPOTENCY_KEY_REUSED` `IDEMPOTENCY_RESULT_INVALID` `INVALID_REQUEST` `LATENESS_SETTINGS_INVALID` `PAYROLL_BASE_PAY_INVALID` `PAYROLL_CALCULATION_COMMIT_CONFLICT` `PAYROLL_CALCULATION_LOCK_CONFLICT` `PAYROLL_EMPLOYEE_NOT_IN_FROZEN_ROSTER` `PAYROLL_PERIOD_CLOSED` `PAYROLL_PERIOD_NOT_FOUND` `PAYROLL_ROSTER_REQUIRED` `PAYROLL_SALARY_SNAPSHOT_INVALID` `PAYROLL_SHIFT_SNAPSHOT_PROVENANCE_REQUIRED` `PAYROLL_SNAPSHOT_REQUIRED` `PAYROLL_TIMEZONE_CHANGE_UNSUPPORTED` `PAYROLL_TIMEZONE_SNAPSHOT_REQUIRED` `REQUEST_IN_PROGRESS` |
| GET | `/admin/payroll-periods/final-pay` | `listPayrollFinalPaySnapshots` (payroll-approval.ts) | `payroll.read` + reachable mid password change | `after_employee_id` `limit` `period_id` | `FORBIDDEN` `INVALID_FILTER` `PAYROLL_FINAL_PAY_SOURCE_INVALID` `PAYROLL_PERIOD_NOT_FOUND` |
| POST | `/admin/payroll-periods/final-pay` | `createPayrollFinalPaySnapshots` (payroll.ts) | `payroll.approve` + reachable mid password change | `employee_ids` `idempotency_key` `period_id` | `FORBIDDEN` `IDEMPOTENCY_KEY_REUSED` `IDEMPOTENCY_RESULT_INVALID` `INVALID_REQUEST` `PAYROLL_CALCULATION_SOURCE_SNAPSHOT_INVALID` `PAYROLL_DAY_CALCULATIONS_INCOMPLETE` `PAYROLL_DEDUCTIONS_NOT_FINAL` `PAYROLL_EMPLOYEE_NOT_IN_FROZEN_ROSTER` `PAYROLL_FINAL_PAY_ALREADY_EXISTS` `PAYROLL_FINAL_PAY_COMMIT_CONFLICT` `PAYROLL_FINAL_PAY_MONEY_RANGE` `PAYROLL_FINAL_PAY_SOURCE_INVALID` `PAYROLL_LATENESS_RESERVATIONS_INCOMPLETE` `PAYROLL_LATENESS_RESERVATION_INVALID` `PAYROLL_PERIOD_CLOSED` `PAYROLL_PERIOD_NOT_FOUND` `PAYROLL_ROSTER_REQUIRED` `REQUEST_IN_PROGRESS` `SELF_APPROVAL_FORBIDDEN` |
| POST | `/admin/payroll-periods/approve` | `approvePayrollPeriod` (payroll-approval.ts) | `payroll.approve` + reachable mid password change | `idempotency_key` `period_id` | `DEPUTY_APPROVAL_REQUIRED` `FORBIDDEN` `IDEMPOTENCY_KEY_REUSED` `IDEMPOTENCY_RESULT_INVALID` `INVALID_FILTER` `INVALID_REQUEST` `PAYROLL_APPROVAL_BLOCKED` `PAYROLL_APPROVAL_COMMIT_CONFLICT` `PAYROLL_CALCULATION_SOURCE_SNAPSHOT_INVALID` `PAYROLL_FINAL_PAY_SNAPSHOTS_INCOMPLETE` `PAYROLL_FINAL_PAY_SOURCE_INVALID` `PAYROLL_LATENESS_AMOUNT_INVALID` `PAYROLL_NOT_READY_FOR_APPROVAL` `PAYROLL_PERIOD_ALREADY_APPROVED` `PAYROLL_PERIOD_CLOSED` `PAYROLL_PERIOD_NOT_FOUND` `PAYROLL_RECONCILIATION_UNAVAILABLE` `PAYROLL_SELF_APPROVAL_FORBIDDEN` `REQUEST_IN_PROGRESS` |
| POST | `/admin/payroll-periods/close` | `closePayrollPeriod` (payroll-close.ts) | `payroll.close` + reachable mid password change | `idempotency_key` `period_id` | `FORBIDDEN` `IDEMPOTENCY_KEY_REUSED` `IDEMPOTENCY_RESULT_INVALID` `INVALID_REQUEST` `PAYROLL_DEPUTY_APPROVAL_REQUIRED` `PAYROLL_PERIOD_ALREADY_CLOSED` `PAYROLL_PERIOD_CLOSE_BLOCKED` `PAYROLL_PERIOD_CLOSE_CONFLICT` `PAYROLL_PERIOD_NOT_FOUND` `REQUEST_IN_PROGRESS` |
| GET | `/admin/payroll-periods/calculations` | `listPayrollDayCalculations` (payroll.ts) | `payroll.read` + reachable mid password change | `after_employee_id` `limit` `period_id` | `FORBIDDEN` `INVALID_FILTER` `PAYROLL_PERIOD_NOT_FOUND` |
| GET | `/admin/payroll-periods/reconciliation` | `getPayrollReconciliation` (payroll.ts) | `payroll.read` + reachable mid password change | `period_id` | `FORBIDDEN` `INVALID_FILTER` `PAYROLL_CALCULATION_SOURCE_SNAPSHOT_INVALID` `PAYROLL_LATENESS_AMOUNT_INVALID` `PAYROLL_PERIOD_NOT_FOUND` |
| GET | `/finance/deductions` | `listDeductions` (expenses.ts) | `employee` with `self.payroll.read` or `general_supervisor` with `expenses.review` or `general_supervisor` with `penalties.create` or `ops_manager`/`gm`/`deputy_accounts` with `expenses.read` or `ops_manager`/`gm`/`deputy_accounts` with `penalties.read` (the handler's own check) + reachable mid password change | `category` `limit` `month` `status` | `FORBIDDEN` `INVALID_FILTER` |
| PATCH | `/finance/expenses/{id}` | `editExpense` (expenses.ts) | `requests.add` + reachable mid password change | `amount_piasters` `description` `idempotency_key` | `EDIT_WINDOW_CLOSED` `EXPENSE_ALREADY_DECIDED` `EXPENSE_EDIT_CONFLICT` `FORBIDDEN` `IDEMPOTENCY_KEY_REUSED` `IDEMPOTENCY_RESULT_INVALID` `INVALID_REQUEST` `MONTH_CLOSED` `NOT_FOUND` `REQUEST_IN_PROGRESS` |
| POST | `/finance/expenses/{id}/cancel` | `cancelExpense` (expenses.ts) | `requests.add` + reachable mid password change | `reason` | `CONCURRENT_DECISION` `EDIT_WINDOW_CLOSED` `EXPENSE_ALREADY_DECIDED` `FORBIDDEN` `INVALID_REQUEST` `MONTH_CLOSED` `NOT_FOUND` |
| GET | `/me/movements` | `myMovements` (expenses.ts) | his own record, or `self.payroll.read` + reachable mid password change | `month` | `FORBIDDEN` `INVALID_MONTH` `NOT_AN_EMPLOYEE` |
| POST | `/finance/extra-shifts` | `createExtraShiftRequest` (extra-shifts.ts) | `employee` or `general_supervisor` + `extra_shifts.confirm` + reachable mid password change | `application_date` `catalog_id` `employee_id` `idempotency_key` | `EXTRA_SHIFT_EMPLOYEE_OR_PERIOD_NOT_ELIGIBLE` `EXTRA_SHIFT_REQUEST_CONFLICT` `EXTRA_SHIFT_REQUEST_CONFLICT_OR_DUPLICATE` `FORBIDDEN` `IDEMPOTENCY_KEY_REUSED` `IDEMPOTENCY_RESULT_INVALID` `INVALID_REQUEST` `REQUEST_IN_PROGRESS` |
| POST | `/finance/extra-shifts/confirm` | `confirmExtraShiftRequest` (extra-shifts.ts) | `extra_shifts.confirm` + reachable mid password change | `decision` `reason` `request_id` | `EXTRA_SHIFT_CONFIRMATION_REJECTED` `EXTRA_SHIFT_NOT_FOUND_OR_NOT_IN_SCOPE_OR_ALREADY_DECIDED` `EXTRA_SHIFT_PRICE_NOT_CONFIGURED` `FORBIDDEN` `INVALID_REQUEST` |
| POST | `/finance/extra-shifts/decision` | `decideExtraShiftRequest` (extra-shifts.ts) | `extra_shifts.manage` + reachable mid password change | `decision` `reason` `request_id` | `CONCURRENT_DECISION_OR_SELF_APPROVAL` `EXTRA_SHIFT_DECISION_REJECTED` `EXTRA_SHIFT_PRICE_NOT_CONFIGURED` `FORBIDDEN` `INVALID_REQUEST` `INVALID_STATE` `NOT_FOUND` `SELF_APPROVAL_FORBIDDEN` |
| GET | `/finance/extra-shifts` | `listExtraShiftRequests` (extra-shifts.ts) | `extra_shifts.read` + reachable mid password change | `limit` `month` `status` | `FORBIDDEN` `INVALID_FILTER` |
| GET | `/finance/extra-shifts/catalog` | `listExtraShiftCatalog` (extra-shifts.ts) | `extra_shifts.read` + reachable mid password change | `on_date` | `FORBIDDEN` `INVALID_DATE` |
| POST | `/admin/extra-shifts/catalog` | `createExtraShiftCatalog` (extra-shifts.ts) | `extra_shifts.manage` + reachable mid password change | `code` `effective_from` `idempotency_key` `label` `price_piasters` | `EXTRA_SHIFT_CATALOG_CONFLICT` `FORBIDDEN` `IDEMPOTENCY_KEY_REUSED` `IDEMPOTENCY_RESULT_INVALID` `INVALID_REQUEST` `REQUEST_IN_PROGRESS` |
| POST | `/admin/extra-shifts/prices` | `addExtraShiftPrice` (extra-shifts.ts) | `extra_shifts.manage` + reachable mid password change | `catalog_id` `effective_from` `idempotency_key` `price_piasters` | `EXTRA_SHIFT_PRICE_CONFLICT` `EXTRA_SHIFT_PRICE_CONFLICT_OR_CHRONOLOGY_INVALID` `FORBIDDEN` `IDEMPOTENCY_KEY_REUSED` `IDEMPOTENCY_RESULT_INVALID` `INVALID_REQUEST` `REQUEST_IN_PROGRESS` |
| POST | `/admin/bonuses` | `createBonusAward` (extra-shifts.ts) | `bonuses.manage` + reachable mid password change | `amount_piasters` `employee_id` `idempotency_key` `month_key` `reason` | `BONUS_AWARD_CONFLICT` `BONUS_EMPLOYEE_OR_OPEN_PAYROLL_SNAPSHOT_REQUIRED` `FORBIDDEN` `IDEMPOTENCY_KEY_REUSED` `IDEMPOTENCY_RESULT_INVALID` `INVALID_REQUEST` `REQUEST_IN_PROGRESS` `SELF_APPROVAL_FORBIDDEN` |
| GET | `/finance/bonuses` | `listBonusAwards` (extra-shifts.ts) | `bonuses.read` + reachable mid password change | `limit` `month` | `FORBIDDEN` `INVALID_FILTER` |
| POST | `/finance/expenses` | `createExpense` (expenses.ts) | `employee` + `requests.add` + reachable mid password change | `amount_piasters` `description` `idempotency_key` | `EXPENSE_CREATE_CONFLICT` `FORBIDDEN` `IDEMPOTENCY_KEY_REUSED` `IDEMPOTENCY_RESULT_INVALID` `INVALID_REQUEST` `OPEN_PAYROLL_SNAPSHOT_NOT_FOUND` `REQUEST_IN_PROGRESS` |
| POST | `/admin/expenses` | `createAdminExpense` (expenses.ts) | `expenses.admin` + reachable mid password change | `amount_piasters` `description` `employee_id` `idempotency_key` | `ADMIN_EXPENSE_CREATE_CONFLICT` `FORBIDDEN` `IDEMPOTENCY_KEY_REUSED` `IDEMPOTENCY_RESULT_INVALID` `INVALID_REQUEST` `OPEN_PAYROLL_SNAPSHOT_NOT_FOUND` `REQUEST_IN_PROGRESS` `SELF_APPROVAL_FORBIDDEN` |
| POST | `/finance/deductions/decision` | `decideDeduction` (expenses.ts) | `expenses.review` + reachable mid password change | `decision` `deduction_id` `reason` | `CONCURRENT_DECISION` `DECISION_REJECTED` `EXPENSE_MONTHLY_CAP_EXCEEDED` `FINAL_APPROVAL_DISABLED` `FORBIDDEN` `INVALID_REQUEST` `INVALID_STATE` `NOT_FOUND` `SELF_APPROVAL_FORBIDDEN` `SUPERVISOR_IDENTITY_REQUIRED` `SUPERVISOR_REVIEW_REQUIRED` |
| GET | `/finance/penalties` | `listPenalties` (penalties.ts) | `general_supervisor` with `penalties.create` (the handler's own check) + reachable mid password change | `limit` `month` `status` | `FORBIDDEN` `INVALID_FILTER` |
| GET | `/finance/penalty-rules` | `listPenaltyRules` (penalties.ts) | `general_supervisor` with `penalties.create` (the handler's own check) + reachable mid password change | `on_date` | `FORBIDDEN` `INVALID_DATE` |
| POST | `/admin/penalty-rules` | `createPenaltyRule` (penalties.ts) | `penalties.manage` + reachable mid password change | `amount_piasters` `effective_from` `effective_to` `idempotency_key` `label` `rule_code` | `FORBIDDEN` `IDEMPOTENCY_KEY_REUSED` `IDEMPOTENCY_RESULT_INVALID` `INVALID_REQUEST` `PENALTY_RULE_CREATE_CONFLICT` `REQUEST_IN_PROGRESS` |
| POST | `/finance/penalties` | `createPenalty` (penalties.ts) | `penalties.create` + reachable mid password change | `employee_id` `idempotency_key` `incident_date` `reason` `rule_id` | `FORBIDDEN` `IDEMPOTENCY_KEY_REUSED` `IDEMPOTENCY_RESULT_INVALID` `INVALID_REQUEST` `PENALTY_CREATE_CONFLICT` `PENALTY_NOT_ELIGIBLE_OR_PAYROLL_SNAPSHOT_MISSING` `REQUEST_IN_PROGRESS` `SELF_APPROVAL_FORBIDDEN` `SUPERVISOR_IDENTITY_REQUIRED` |
| POST | `/finance/penalties/decision` | `decidePenalty` (penalties.ts) | `penalties.decide` + reachable mid password change | `decision` `deduction_id` `reason` | `CONCURRENT_DECISION` `DECISION_REJECTED` `FORBIDDEN` `INVALID_REQUEST` `INVALID_STATE` `NOT_FOUND` `SELF_APPROVAL_FORBIDDEN` |
| POST | `/admin/sites` | `saveSite` (organization.ts) | `sites.manage` + reachable mid password change | `code` `contract_duration_months` `contract_start_date` `is_active` `name` `site_id` | `FORBIDDEN` `INVALID_CONTRACT` `INVALID_REQUEST` `NOT_FOUND` `SITE_CONFLICT` |
| POST | `/admin/sites/update` | `saveSite` (organization.ts) | `sites.manage` + reachable mid password change | `code` `contract_duration_months` `contract_start_date` `is_active` `name` `site_id` | `FORBIDDEN` `INVALID_CONTRACT` `INVALID_REQUEST` `NOT_FOUND` `SITE_CONFLICT` |
| POST | `/admin/jobs` | `saveJob` (organization.ts) | `employees.manage` + reachable mid password change | `code` `is_active` `job_id` `title` | `FORBIDDEN` `INVALID_REQUEST` `JOB_CONFLICT` `NOT_FOUND` |
| POST | `/admin/jobs/update` | `saveJob` (organization.ts) | `employees.manage` + reachable mid password change | `code` `is_active` `job_id` `title` | `FORBIDDEN` `INVALID_REQUEST` `JOB_CONFLICT` `NOT_FOUND` |
| POST | `/admin/employees` | `saveEmployee` (organization.ts) | `employees.manage` + reachable mid password change | `employee_code` `employee_id` `employment_status` `full_name` `hired_at` `job_id` `mobile` `national_id` `site_id` `terminated_at` | `EMPLOYEE_CONFLICT_OR_REFERENCE` `EMPLOYEE_HIRE_DATE_IMMUTABLE` `EMPLOYEE_TERMINATION_DATE_IMMUTABLE_AFTER_PAYROLL_SNAPSHOT` `EMPLOYEE_TERMINATION_DATE_REQUIRED_OR_INVALID` `FORBIDDEN` `INACTIVE_OR_MISSING_REFERENCE` `INVALID_REQUEST` `NOT_FOUND` |
| POST | `/admin/employees/update` | `saveEmployee` (organization.ts) | `employees.manage` + reachable mid password change | `employee_code` `employee_id` `employment_status` `full_name` `hired_at` `job_id` `mobile` `national_id` `site_id` `terminated_at` | `EMPLOYEE_CONFLICT_OR_REFERENCE` `EMPLOYEE_HIRE_DATE_IMMUTABLE` `EMPLOYEE_TERMINATION_DATE_IMMUTABLE_AFTER_PAYROLL_SNAPSHOT` `EMPLOYEE_TERMINATION_DATE_REQUIRED_OR_INVALID` `FORBIDDEN` `INACTIVE_OR_MISSING_REFERENCE` `INVALID_REQUEST` `NOT_FOUND` |
| DELETE | `/admin/employees/{id}` | `deleteEmployee` (organization.ts) | `employees.delete` + reachable mid password change | `reason` | `EMPLOYEE_HAS_FINANCIAL_HISTORY` `EMPLOYEE_HAS_RECORDS` `EMPLOYEE_HAS_USER_ACCOUNT` `EMPLOYEE_NOT_FOUND` `FORBIDDEN` `INVALID_EMPLOYEE` `INVALID_REQUEST` `REASON_REQUIRED` |
| GET | `/finance/audit` | `listAuditEvents` (audit.ts) | `!(await loadPermissions(env,actor)).includes("audit.read")` + reachable mid password change | `action` `before_created_at` `before_id` `from` `limit` `target_id` `target_type` `to` | `FORBIDDEN` `INVALID_FILTER` |
| GET | `/admin/permissions/catalog` | `listPermissionCatalog` (permissions.ts) | `ops_manager` only (guard on the route line) | — | `FORBIDDEN` |
| GET | `/admin/users/permissions` | `listUserPermissions` (permissions.ts) | `ops_manager` only (guard on the route line) | `user_id` | `FORBIDDEN` `INVALID_USER_ID` `USER_NOT_FOUND` |
| POST | `/admin/permissions/override` | `setUserPermissionOverride` (permissions.ts) | `ops_manager` only (guard on the route line) | — | `FORBIDDEN` `IDEMPOTENCY_KEY_REUSED` `IDEMPOTENCY_RESULT_INVALID` `INVALID_REQUEST` `PERMISSION_ALREADY_GRANTED` `PERMISSION_NOT_GRANTABLE` `PERMISSION_OUTSIDE_ROLE_CEILING` `PERMISSION_OVERRIDE_CONFLICT` `REQUEST_IN_PROGRESS` `USER_INACTIVE` `USER_NOT_FOUND` |
| GET | `/admin/general-supervisor-assignments` | `listGeneralSupervisorAssignments` (supervisor-assignments.ts) | `ops_manager` only (guard on the route line) | — | `FORBIDDEN` |
| POST | `/admin/general-supervisor-assignments` | `mutateGeneralSupervisorAssignment` (supervisor-assignments.ts) | `ops_manager` only (guard on the route line) | `action` `employee_id` `supervisor_user_id` | `ACTIVE_ASSIGNMENT_NOT_FOUND` `ASSIGNMENT_ALREADY_ACTIVE` `ASSIGNMENT_ALREADY_RECORDED` `ASSIGNMENT_FAILED` `ASSIGNMENT_PRESERVE_CONFLICT` `ASSIGNMENT_PRESERVE_FAILED` `ASSIGNMENT_RESTORE_FAILED` `CONCURRENT_ASSIGNMENT_CHANGE` `EMPLOYEE_MUST_BE_ACTIVE_TO_RESTORE` `EMPLOYEE_NOT_SUSPENDED` `FORBIDDEN` `IDENTITY_MAPPING_FAILED` `INVALID_REQUEST` `INVALID_SUPERVISOR_OR_EMPLOYEE` `INVALID_SUPERVISOR_OR_IDENTITY_EMPLOYEE` `SELF_ASSIGNMENT_FORBIDDEN` `SUPERVISOR_IDENTITY_REQUIRED` |
| GET | `/admin/users` | `listUsers` (users.ts) | `ops_manager` only (guard on the route line) | — | `FORBIDDEN` |
| POST | `/admin/users` | `createUser` (users.ts) | `ops_manager` only (guard on the route line) | — | `CREATE_FAILED` `FORBIDDEN` `INVALID_REQUEST` `USER_CONFLICT` |
| POST | `/admin/users/update` | `updateUser` (users.ts) | `ops_manager` only (guard on the route line) | — | `CONCURRENT_UPDATE` `FORBIDDEN` `GENERAL_SUPERVISOR_MUST_NOT_HAVE_EMPLOYEE_LINK` `GS_HAS_ACTIVE_ASSIGNMENTS` `INVALID_REQUEST` `NOT_FOUND` |
| POST | `/admin/users/password-reset` | `adminResetPassword` (users.ts) | `ops_manager` only (guard on the route line) | — | `FORBIDDEN` `INVALID_REQUEST` `NOT_FOUND` `REASON_REQUIRED` |
| GET | `/admin/devices` | `listDevices` (identity.ts) | `ops_manager` only (guard on the route line) | — | `FORBIDDEN` |
| POST | `/admin/devices/decision` | `decideDevice` (identity.ts) | `ops_manager` only (guard on the route line) | — | `CONCURRENT_UPDATE` `FORBIDDEN` `INVALID_REQUEST` `INVALID_STATE` `NOT_FOUND` `SELF_APPROVAL_FORBIDDEN` |

## Notes

The table above is generated from the code. This page is the part a table cannot carry: what a code
means when two routes use the same word for different things, and which refusals are a database
guard rather than a handler decision.

### The two gates the router applies before any handler

- `src/index.ts:82`: once a session exists and the password change is still pending, every route
  below that line answers `403 PASSWORD_CHANGE_REQUIRED`. The rows marked "reachable mid password
  change" sit above it, which is why changing the password and reading `/auth/me` work while the
  rest of the server is closed.
- `src/index.ts:145`: every route below that line answers `403 FORBIDDEN` to anyone who is not
  `ops_manager`, before the handler's own guard is even reached.

### What each route refuses, in prose

The database can refuse a write after the handler has decided to allow it; when it does, the route
answers `500 INTERNAL_ERROR` with a request id and the reason is in the Worker log, not in the
response.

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
- `GET /me/payslip/{month}`: `403 NOT_AN_EMPLOYEE` for a user with no employee record,
  `403 FORBIDDEN` when the request names another employee, `400 INVALID_MONTH` for a month that is
  not `YYYY-MM`.
- `GET /me/money`: `403 NOT_AN_EMPLOYEE` only. It takes no parameters and always reports the
  current Cairo month, so there is no month to get wrong and no employee to name.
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

### The `Refuses` column is a superset

It lists every code the handler and the helpers it calls can answer, so a route can show a code its
own path never produces. It never omits one: if a code is missing from a row, that route cannot
return it.

### `(unreachable)` means the router answered first

A code marked `(unreachable)` is real code in the handler, and a caller can never see it. The route
pattern already constrains that value: `{month}` only matches `\d{4}-(0[1-9]|1[0-2])` and `{id}`
only matches a 36-character hex uuid, so a malformed value never reaches the handler's own check.
The request falls through the whole route table, whatever the handler would have said, and the
answer depends on who asked: a caller below the ops tail is stopped by the router's ops-only gate
and gets `403 FORBIDDEN`, while an `ops_manager` reaches the router's last line and gets
`404 NOT_FOUND`. The marker exists so the page describes what a caller actually gets. Checked live:
`GET /reports/payroll/2026-13` is `404 NOT_FOUND` as ops and `403 FORBIDDEN` as an employee,
`GET /me/payslip/2026-13` and `POST /notifications/not-a-uuid/read` the same, and never the
`400 INVALID_MONTH` or `400 INVALID_NOTIFICATION` sitting in the handlers.
