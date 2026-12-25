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
const rows = [];
for (const [name, { file, body }] of [...current].sort()) {
  if (!/role\s*=/.test(body)) continue;
  const roles = [...new Set([...body.matchAll(/role\s*=\s*'(\w+)'/g)].map((m) => m[1]))].sort();
  const withKey = /user_permission_overrides/.test(body);
  rows.push(`| \`${name}\` | ${file.replace(/^migrations\//, "")} | ${roles.map((r) => "`" + r + "`").join(", ") || "—"} | ${MOVED[name] ? "اتحرك لمفتاح في " + MOVED[name] : withKey ? "بيقرا المفتاح" : "**لسه بالدور**"} |`);
}
const moved = rows.filter((r) => r.includes("اتحرك") || r.includes("بيقرا المفتاح")).length;
process.stdout.write(`# الترجرات اللي بتفرض دور في قاعدة البيانات

مولّد من الميجريشنات: \`node scripts/role-triggers.mjs > docs/role-triggers.md\`.
\`tests/role-triggers.test.mjs\` بيفشل لو الملف والكود اختلفوا.

القاعدة: السيرفر بيقرر بالصلاحية، والترجر اللي بيقرر بالدور مصدر تاني للحقيقة — بيرفض مفتاح ممنوح
بعد ما الهاندلر وافق. كل صف هنا إما اتحوّل لمفتاح (ميجريشن في العمود الأخير) أو لسه محتاج مراجعة.

- ترجرات بتيجي في الملف ده: **${rows.length}**
- اتحوّلت لمفتاح أو بتقرا المفتاح: **${moved}**
- لسه بالدور: **${rows.length - moved}**

| الترجر | الميجريشن | الأدوار المذكورة | الحالة |
| --- | --- | --- | --- |
${rows.join("\n")}
`);
