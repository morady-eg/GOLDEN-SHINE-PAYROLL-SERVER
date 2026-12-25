// Every database trigger that mentions a role, generated from the migrations.
//
// The server decides with permissions; a trigger that decides with a role is a second source of
// truth, and it refuses a granted key after the handler has already said yes. This list is the
// worklist: each row is either already moved to a key (the migration named in the last column) or
// still to audit.
//
//   node scripts/role-triggers.mjs > docs/role-triggers.md
import { readdir, readFile } from "node:fs/promises";

const dir = new URL("../migrations/", import.meta.url);
const files = (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort();
const current = new Map(); // name -> {file, body}
for (const file of files) {
  const text = await readFile(new URL(file, dir), "utf8");
  for (const m of text.matchAll(/CREATE TRIGGER (?:IF NOT EXISTS )?(\w+)([\s\S]*?)END;/g)) {
    const [, name, body] = m;
    const drop = text.lastIndexOf(`DROP TRIGGER IF EXISTS ${name}`);
    if (drop !== -1 && drop < m.index) current.delete(name);
    current.set(name, { file, body });
  }
}
const MOVED = {
  "trg_permission_override_insert_guard": "0075",
  "trg_permission_override_update_guard": "0075",
  "trg_user_supervisor_role_guard": "0076",
  "trg_attendance_source_insert_guard": "0077",
  "trg_attendance_source_update_guard": "0077",
  "trg_weekly_rest_decision_ops": "0079"
};

// How each trigger that mentions a role is classified. The rule from the review: a trigger stays
// role-based only when the role IS the rule (nobody approves his own request, a general supervisor
// must have an employee file, a reviewer must be the assigned supervisor). When the role is really
// answering "who is allowed to do this", the permission is the place for it, and the trigger has to
// move to a key.
const INTEGRITY = new Set(["trg_payroll_snapshot_salary_source_guard","trg_payroll_snapshot_midmonth_salary_change","trg_payroll_snapshot_termination_source_guard","trg_payroll_snapshot_weekly_rest_schedule_guard","trg_payroll_period_close_requires_day_calculations"]);
const BEHAVIOUR = new Set(["trg_employee_supervisor_valid_insert", "trg_employee_supervisor_valid_update", "trg_general_supervisor_no_employee_insert", "trg_general_supervisor_no_employee_update", "trg_general_supervisor_requires_employee_insert", "trg_general_supervisor_requires_employee_update", "trg_employee_user_link_insert", "trg_employee_user_link_update", "trg_weekly_rest_requester_role", "trg_weekly_rest_gs_identity_guard", "trg_penalty_gs_identity_guard", "trg_gs_identity_insert_guard", "trg_gs_identity_update_guard", "trg_gs_assignment_insert_guard", "trg_gs_assignment_update_guard", "trg_deduction_initial_state_actor", "trg_expense_request_create_guard", "trg_extra_shift_request_insert_guard", "trg_extra_shift_request_transition_guard", "trg_attendance_review_actor_identity_guard", "trg_attendance_review_transition_guard", "trg_employee_expense_approved_monthly_cap", "trg_user_supervisor_role_guard", "trg_penalty_request_create_guard"]);
const PERMISSION = new Set(["trg_app_release_insert_guard", "trg_attendance_grace_insert_guard", "trg_bonus_award_insert_guard", "trg_deduction_admin_origin_insert_guard", "trg_deduction_decision_actor", "trg_device_decision_guard", "trg_employee_weekly_rest_schedule_delete_guard", "trg_employee_weekly_rest_schedule_insert_guard", "trg_employee_weekly_rest_schedule_update_guard", "trg_extra_shift_catalog_insert_guard", "trg_extra_shift_price_insert_guard", "trg_final_pay_insert_guard", "trg_manual_disbursement_insert_guard", "trg_payroll_approval_insert_guard", "trg_payroll_calculation_lock_insert", "trg_payroll_calculation_lock_update", "trg_payroll_day_calculation_insert_guard", "trg_payroll_earnings_insert_guard", "trg_payroll_lateness_reservation_insert_guard", "trg_payroll_period_close_ops", "trg_payroll_period_close_request", "trg_payroll_period_create_ops", "trg_payroll_period_create_request", "trg_payroll_roster_manifest_insert_guard", "trg_payroll_snapshot_insert_ops", "trg_penalty_rule_create_ops", "trg_salary_history_insert_ops_order", "trg_shift_assignment_active_insert", "trg_shift_assignment_closure_insert_guard", "trg_gs_assignment_deactivate_ops_only"]);

const rows = [];
const unclassified = [];
for (const [name, { file, body }] of [...current].sort()) {
  if (!/role\s*=/.test(body)) continue;
  const roles = [...new Set([...body.matchAll(/role\s*=\s*'(\w+)'/g)].map((m) => m[1]))].sort();
  const withKey = /user_permission_overrides/.test(body);
  const verdict = MOVED[name]
    ? "اتحرك لمفتاح في " + MOVED[name]
    : withKey
      ? "بيقرا المفتاح"
      : INTEGRITY.has(name)
        ? "تحقق سلامة بيانات — يفضل"
        : BEHAVIOUR.has(name)
        ? "دور كحماية سلوكية — يفضل"
        : PERMISSION.has(name)
          ? "دور كتحديد صلاحية — يتحول لمفتاح"
          : "**مش مصنّف**";
  if (!MOVED[name] && !withKey && !BEHAVIOUR.has(name) && !PERMISSION.has(name) && !INTEGRITY.has(name)) unclassified.push(name);
  rows.push(`| \`${name}\` | ${file.replace(/^migrations\//, "")} | ${roles.map((r) => "`" + r + "`").join(", ") || "—"} | ${verdict} |`);
}
const moved = rows.filter((r) => r.includes("اتحرك") || r.includes("بيقرا المفتاح")).length;
const behavioural = rows.filter((r) => r.includes("حماية سلوكية")).length;
const permissive = rows.filter((r) => r.includes("تحديد صلاحية")).length;
const integrity = rows.filter((r) => r.includes("سلامة بيانات")).length;
process.stdout.write(`# الترجرات اللي بتفرض دور في قاعدة البيانات

مولّد من الميجريشنات: \`node scripts/role-triggers.mjs > docs/role-triggers.md\`.
\`tests/role-triggers.test.mjs\` بيفشل لو الملف والكود اختلفوا.

القاعدة: السيرفر بيقرر بالصلاحية، والترجر اللي بيقرر بالدور مصدر تاني للحقيقة — بيرفض مفتاح ممنوح
بعد ما الهاندلر وافق. كل صف هنا إما اتحوّل لمفتاح (ميجريشن في العمود الأخير) أو لسه محتاج مراجعة.

- ترجرات بتيجي في الملف ده: **${rows.length}**
- اتحوّلت لمفتاح أو بتقرا المفتاح: **${moved}**
- دور كحماية سلوكية (يفضل زي ما هو): **${behavioural}**
- تحقق سلامة بيانات (يفضل زي ما هو): **${integrity}**
- دور كتحديد صلاحية (يتحوّل لمفتاح): **${permissive}**
- مش مصنّف: **${unclassified.length}**${unclassified.length ? " — " + unclassified.join(", ") : ""}

| الترجر | الميجريشن | الأدوار المذكورة | الحالة |
| --- | --- | --- | --- |
${rows.join("\n")}
`);
