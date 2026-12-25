// Regenerates docs/endpoints.md from the route table in src/index.ts and the first guard in
// each handler. Run it after adding a route: node scripts/endpoints.mjs > docs/endpoints.md
import { readFile, readdir } from "node:fs/promises";

const index = await readFile("src/index.ts", "utf8");
const routes = [];
for (const line of index.split("\n")) {
  const method = /request\.method==="(\w+)"/.exec(line);
  if (!method) continue;
  const exact = /url\.pathname==="([^"]+)"/.exec(line);
  const handler = /return await (\w+)\(/.exec(line);
  if (exact) {
    routes.push({ method: method[1], path: exact[1], handler: handler ? handler[1] : "inline" });
    continue;
  }
  const pattern = /\/\^(.+?)\$\//.exec(line);
  if (!pattern) continue;
  const path = pattern[1]
    .replaceAll("\\/", "/")
    .replace("[0-9a-f-]{36}", "{id}")
    .replace("\\d{4}-(0[1-9]|1[0-2])", "{month}");
  routes.push({ method: method[1], path, handler: handler ? handler[1] : "inline" });
}

const handlers = new Map();
for (const file of (await readdir("src")).filter((name) => name.endsWith(".ts"))) {
  const text = await readFile("src/" + file, "utf8");
  for (const match of text.matchAll(/export async function (\w+)\(([^)]*)\)\{/g)) {
    const body = text.slice(match.index + match[0].length, match.index + match[0].length + 1200);
    const guard = /if\((.*?)\)\s*return json\(\{error:"FORBIDDEN"\},403\)/s.exec(body);
    handlers.set(match[1], { file, guard: guard ? guard[1].replace(/\s+/g, " ") : "" });
  }
}

const who = (guard) => {
  if (!guard) return "any signed-in session";
  const parts = [];
  for (const role of guard.matchAll(/actor\.role(?:!==|===)"(\w+)"/g)) parts.push(`role \`${role[1]}\``);
  for (const permission of guard.matchAll(/"([a-z_.]+)"\)\)/g)) parts.push(`\`${permission[1]}\``);
  for (const permission of guard.matchAll(/has\(env,actor,"([a-z_.]+)"\)/g)) parts.push(`\`${permission[1]}\``);
  return [...new Set(parts)].join(" + ") || guard.slice(0, 120);
};

const lines = [
  "# Endpoints",
  "",
  "Every route the server answers, who may call it, and what it refuses. Generated from",
  "`src/index.ts` and the first guard in each handler: run `node scripts/endpoints.mjs > docs/endpoints.md`",
  "after adding a route so it never drifts.",
  "",
  "`/health`, `/app/version`, `/auth/login`, `/auth/logout` and the password-reset pair are the only",
  "routes that answer without a session; everything else answers `401 UNAUTHORIZED` first.",
  "",
  "| Method | Path | Handler | Who may call it |",
  "| --- | --- | --- | --- |",
];
for (const route of routes) {
  const entry = handlers.get(route.handler);
  lines.push(`| ${route.method} | \`${route.path}\` | \`${route.handler}\`${entry ? ` (${entry.file})` : ""} | ${entry ? who(entry.guard) : "see handler"} |`);
}
lines.push(
  "",
  "## Errors the Group A-D slices add",
  "",
  "- `403 FORBIDDEN` when the role or the permission does not cover the route.",
  "- `POST /admin/locks/unlock`: `404 LOCK_NOT_FOUND`, `409 LOCK_ACTIVE` (lease still running),",
  "  `409 LOCK_COMPLETED`, `409 LOCK_ALREADY_RELEASED`, `409 LOCK_NOT_RELEASED`.",
  "- `POST /attendance/{id}/edit`: `409 ATTENDANCE_REVIEWED_LOCKED` (0054 freezes a reviewed day),",
  "  `409 PERIOD_NOT_OPEN`, `409 ALREADY_CALCULATED`, `409 CONCURRENT_EDIT`, `409 CLOCK_IN_REQUIRED`,",
  "  `400 REASON_REQUIRED`, `400 NO_CHANGE`, `400 INVALID_STATUS`, `400 INVALID_TIMESTAMP`.",
  "- `GET /admin/locks`: `400 INVALID_STATUS`.",
  "- `GET /admin/attendance/grace`: `400 INVALID_DATE`.",
  "- `GET /reports/attendance.pdf`: same data and the same errors as `GET /reports/attendance`.",
  "",
);
process.stdout.write(lines.join("\n"));
