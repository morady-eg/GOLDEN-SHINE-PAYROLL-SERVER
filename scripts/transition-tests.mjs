// Which handler test drives which transition gate.
//
// A trigger that decides whether a status change is allowed is only as good as the test that walks it:
// the extra-shift hand-off had no such test, and a broken fixture looked like a broken trigger for an
// hour. This map is the list, and tests/transition-tests.test.mjs fails when a gate has no test or a
// test file it names has gone.
//
//   node scripts/transition-tests.mjs > docs/transition-tests.md
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url);
// gate trigger -> the handler that performs the transition, and the test that drives it
const GATES = [
  ["trg_weekly_rest_decision_ops", "decideWeeklyRest", "tests/employee-changes.integration.test.mjs"],
  ["trg_extra_shift_request_transition_guard", "confirmExtraShiftRequest", "tests/extra-shift-final-approval.integration.test.mjs"],
  ["trg_extra_shift_request_transition_guard", "decideExtraShiftRequest", "tests/ported-guards.integration.test.mjs"],
  ["trg_attendance_review_transition_guard", "reviewAttendance", "tests/attendance-final-approval.integration.test.mjs"],
  ["trg_attendance_review_actor_identity_guard", "reviewAttendance", "tests/attendance-final-approval.integration.test.mjs"],
  ["trg_deduction_decision_actor", "decideDeduction", "tests/d1-final-pay.integration.test.mjs"],
  ["trg_deduction_transition_allowlist", "decideDeduction", "tests/d1-final-pay.integration.test.mjs"],
  ["trg_device_decision_guard", "decideDevice", "tests/identity.integration.test.mjs"],
  ["trg_payroll_period_close_ops", "closePayrollPeriod", "tests/d1-final-pay.integration.test.mjs"],
  ["trg_payroll_approval_insert_guard", "approvePayrollPeriod", "tests/d1-final-pay.integration.test.mjs"]
];
const rows = GATES.map(([trigger, handler, test]) => {
  const present = existsSync(fileURLToPath(new URL(test, root)));
  return `| \`${trigger}\` | \`${handler}\` | \`${test}\` | ${present ? "موجود" : "**مفقود**"} |`;
});
process.stdout.write(`# كل ترجر بيحكم على انتقال حالة → الاختبار اللي بيمشّي الانتقال

مولّد من القايمة في \`scripts/transition-tests.mjs\`: \`node scripts/transition-tests.mjs > docs/transition-tests.md\`.
\`tests/transition-tests.test.mjs\` بيفشل لو ملف اختبار اتشال أو الاسم اتغيّر.

السبب: ترجر الوردية الإضافية كان بيحكم على الانتقال ومكانش فيه أي اختبار بيمشّي الانتقال من الهاندلر،
فبق في الـfixture فضل مستخبي واتقرا غلط على إنه بق في الترجر.

| الترجر | الهاندلر | الاختبار | الحالة |
| --- | --- | --- | --- |
${rows.join("\n")}
`);
