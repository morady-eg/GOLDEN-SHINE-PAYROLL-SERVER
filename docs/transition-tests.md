# كل ترجر بيحكم على انتقال حالة → الاختبار اللي بيمشّي الانتقال

مولّد من القايمة في `scripts/transition-tests.mjs`: `node scripts/transition-tests.mjs > docs/transition-tests.md`.
`tests/transition-tests.test.mjs` بيفشل لو ملف اختبار اتشال أو الاسم اتغيّر.

السبب: ترجر الوردية الإضافية كان بيحكم على الانتقال ومكانش فيه أي اختبار بيمشّي الانتقال من الهاندلر،
فبق في الـfixture فضل مستخبي واتقرا غلط على إنه بق في الترجر.

| الترجر | الهاندلر | الاختبار | الحالة |
| --- | --- | --- | --- |
| `trg_weekly_rest_decision_ops` | `decideWeeklyRest` | `tests/employee-changes.integration.test.mjs` | موجود |
| `trg_extra_shift_request_transition_guard` | `confirmExtraShiftRequest` | `tests/extra-shift-final-approval.integration.test.mjs` | موجود |
| `trg_extra_shift_request_transition_guard` | `decideExtraShiftRequest` | `tests/ported-guards.integration.test.mjs` | موجود |
| `trg_attendance_review_transition_guard` | `reviewAttendance` | `tests/attendance-final-approval.integration.test.mjs` | موجود |
| `trg_attendance_review_actor_identity_guard` | `reviewAttendance` | `tests/attendance-final-approval.integration.test.mjs` | موجود |
| `trg_deduction_decision_actor` | `decideDeduction` | `tests/d1-final-pay.integration.test.mjs` | موجود |
| `trg_deduction_transition_allowlist` | `decideDeduction` | `tests/d1-final-pay.integration.test.mjs` | موجود |
| `trg_device_decision_guard` | `decideDevice` | `tests/identity.integration.test.mjs` | موجود |
| `trg_payroll_period_close_ops` | `closePayrollPeriod` | `tests/d1-final-pay.integration.test.mjs` | موجود |
| `trg_payroll_approval_insert_guard` | `approvePayrollPeriod` | `tests/d1-final-pay.integration.test.mjs` | موجود |
