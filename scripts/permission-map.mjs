// One table, generated from the code: every permission key and every handler that checks it.
//
// The point is the false promise the review found twice — a key that is in the catalog and changes
// nothing, or a handler that asks for the key and then asks about the role anyway. This script reads
// the source, not a list, so a new gate appears here without anybody remembering to write it down.
//
//   node scripts/permission-map.mjs > docs/permissions-map.md
import { readdir, readFile } from "node:fs/promises";

const dir = new URL("../src/", import.meta.url);
const files = (await readdir(dir)).filter((name) => name.endsWith(".ts")).sort();

const catalogSource = await readFile(new URL("authorization.ts", dir), "utf8");
const keys = [...catalogSource.match(/export const PERMISSIONS=\[(.*?)\] as const;/s)[1].matchAll(/"([a-z_.]+)"/g)].map((m) => m[1]);
const nonGrantable = new Set([...catalogSource.match(/export const NON_GRANTABLE:ReadonlySet<string>=new Set\(\[(.*?)\]\);/s)[1].matchAll(/"([a-z_.]+)"/g)].map((m) => m[1]));

// A gate is any of the four shapes the codebase uses. The helper wrappers (`permitted`, `allowed`,
// `has`) all end up in loadPermissions(...).includes("key").
const gatePatterns = [
  /(?:permitted|allowed|has)\(env,\s*(?:actor|session|session),\s*"([a-z_.]+)"\)/g,
  /loadPermissions\(env,\s*(?:actor|session)\)\)\.includes\("([a-z_.]+)"\)/g,
  /\.includes\("([a-z_.]+)"\)/g
];

const gates = new Map(); // key -> [{file,line,fn,roleCheck}]
const allGateLines = [];
for (const file of files) {
  if (file === "authorization.ts") continue;
  const lines = (await readFile(new URL(file, dir), "utf8")).split("\n");
  let fn = "(module)";
  lines.forEach((text, index) => {
    const decl = text.match(/export async function ([A-Za-z0-9_]+)/);
    if (decl) fn = decl[1];
    const hit = new Set();
    for (const pattern of gatePatterns) for (const m of text.matchAll(pattern)) if (keys.includes(m[1])) hit.add(m[1]);
    // A key chosen by a branch (`actor.role==="employee" ? "a" : "b"`) still guards this line; take
    // every catalog key quoted on a line that calls a gate helper.
    if (/(?:permitted|allowed|has)\(env,|loadPermissions\(env,/.test(text)) {
      for (const m of text.matchAll(/"([a-z_.]+)"/g)) if (keys.includes(m[1])) hit.add(m[1]);
    }
    if (!hit.size) return;
    const roleCheck = /(?:actor|session)\.role/.test(text);
    allGateLines.push({ file, line: index + 1, fn, roleCheck, text: text.trim() });
    for (const key of hit) {
      if (!gates.has(key)) gates.set(key, []);
      gates.get(key).push({ file, line: index + 1, fn, roleCheck });
    }
  });
}

// A key can be guarded by a trigger instead of a handler. `payroll.write` is the first: six triggers
// refuse the write unless the key resolves, which is a stronger guard than a line in src/. Read the
// live trigger definitions (last CREATE TRIGGER for a name wins) and count a key as guarded when a
// trigger names it.
const triggerGates = new Map(); // key -> [trigger]
{
  const { readdirSync } = await import("node:fs");
  const { readFileSync } = await import("node:fs");
  const dirUrl = new URL("../migrations/", import.meta.url);
  const sqlFiles = readdirSync(dirUrl).filter((f) => f.endsWith(".sql")).sort();
  const live = new Map();
  for (const f of sqlFiles) {
    const src = readFileSync(new URL(f, dirUrl), "utf8");
    for (const m of src.matchAll(/CREATE TRIGGER (?:IF NOT EXISTS )?([a-z0-9_]+)/g)) {
      const end = src.indexOf("END;", m.index);
      live.set(m[1], src.slice(m.index, end + 4));
    }
  }
  for (const [name, body] of live) {
    for (const m of body.matchAll(/permission_key\s*=\s*'([a-z_.]+)'/g)) {
      if (!keys.includes(m[1])) continue;
      if (!triggerGates.has(m[1])) triggerGates.set(m[1], []);
      triggerGates.get(m[1]).push(name);
    }
  }
}

const dead = keys.filter((key) => !gates.has(key) && !triggerGates.has(key));
const withRoleCheck = allGateLines.filter((g) => g.roleCheck);
const rows = keys.slice().sort().map((key) => {
  const sites = gates.get(key) ?? [];
  const handlers = [...new Set(sites.map((s) => `${s.fn} (${s.file}:${s.line})`))];
  const triggers = [...new Set(triggerGates.get(key) ?? [])].map((t) => `trigger \`${t}\``);
  const all = [...handlers, ...triggers];
  return `| \`${key}\` | ${nonGrantable.has(key) ? "محجوز" : "قابل للمنح"} | ${all.length ? all.join("<br>") : "**مفيش حارس**"} |`;
});

const out = `# خريطة الصلاحيات — مفتاح ← المسارات اللي بيحرسها

مولّدة من الكود: \`node scripts/permission-map.mjs > docs/permissions-map.md\`.
\`tests/permission-map.test.mjs\` بيفشل لو الملف والكود اختلفوا، أو لو مفتاح في القايمة مش بيحرس أي
حاجة، أو لو حارس صلاحية جنبه فحص دور مكتوب بالإيد.

- المفاتيح في القايمة: **${keys.length}**
- مفاتيح ليها حارس في الكود: **${gates.size}**
- مفاتيح ليها حارس في تريجر: **${triggerGates.size}**${triggerGates.size ? " — " + [...triggerGates].map(([k, t]) => `\`${k}\` (${[...new Set(t)].length} ترجر)`).join(", ") : ""}
- مفاتيح من غير أي حارس: **${dead.length}**${dead.length ? " — " + dead.map((k) => "`" + k + "`").join(", ") : ""}
- حراسات جنبها فحص دور: **${withRoleCheck.length}**${withRoleCheck.length ? " — " + withRoleCheck.map((g) => `${g.fn} (${g.file}:${g.line})`).join(", ") : ""}

| المفتاح | المنح | المسارات اللي بيسألوا عنه |
| --- | --- | --- |
${rows.join("\n")}
`;
process.stdout.write(out);
