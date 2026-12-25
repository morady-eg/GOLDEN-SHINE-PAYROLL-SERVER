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
