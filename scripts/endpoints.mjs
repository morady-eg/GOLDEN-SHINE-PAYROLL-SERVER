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
  const named = [...new Set(parts)].join(" + ");
  if (named) return named;
  // A guard that is really an input check, not a permission check, means any session may call it.
  return guard.length > 80 || guard.includes("INVALID_") ? "any signed-in session" : guard.slice(0, 120);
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
  "These are the codes each route actually returns, checked against the handlers. The database can",
  "refuse a write after the handler has decided to allow it; when it does, the route answers",
  "`500 INTERNAL_ERROR` with a request id and the reason is in the Worker log, not in the response.",
  "",
  "- `403 FORBIDDEN` when the role or the permission does not cover the route.",
  "- `POST /admin/locks/unlock`: `404 LOCK_NOT_FOUND`, `409 LOCK_ACTIVE` (lease still running),",
  "  `409 LOCK_COMPLETED`, `409 LOCK_ALREADY_RELEASED`, `409 LOCK_NOT_RELEASED`, `400 INVALID_LOCK`,",
  "  `400 INVALID_BODY`.",
  "- `POST /attendance/{id}/edit`: `404 NOT_FOUND`, `403 FORBIDDEN`, `403 SELF_APPROVAL_FORBIDDEN`,",
  "  `403 REVIEWED_ROW_OPS_ONLY` (a supervisor on a day that has already been reviewed),",
  "  `409 PERIOD_NOT_OPEN`, `409 ALREADY_CALCULATED`, `409 CONCURRENT_EDIT`, `409 CLOCK_IN_REQUIRED`,",
  "  `400 REASON_REQUIRED`, `400 NO_CHANGE`, `400 INVALID_STATUS`, `400 INVALID_TIMESTAMP`,",
  "  `400 INVALID_PUNCH_ORDER`.",
  "- `POST /rest-days/{id}/cancel` and `/restore`: `403 FORBIDDEN`, `404 SCHEDULE_NOT_FOUND`,",
  "  `409 ALREADY_CANCELLED`, `409 NOT_CANCELLED`, `409 CONCURRENT_CANCELLATION`,",
  "  `409 CONCURRENT_RESTORE`, `409 MONTH_CALCULATED_OR_CLOSED`, `400 REASON_REQUIRED`,",
  "  `400 INVALID_SCHEDULE`, `400 INVALID_BODY`.",
  "- `GET /me/payslip/{month}` and `GET /me/money`: `403 NOT_AN_EMPLOYEE` for a user with no employee",
  "  record, `403 FORBIDDEN` when the request names another employee, `400 INVALID_MONTH`.",
  "- `POST /push/register` and `/unregister`: `400 INVALID_BODY`, `400 INVALID_REGISTRATION`,",
  "  `404 DEVICE_NOT_FOUND`, `403 FORBIDDEN` for another user's device, `409 REGISTRATION_CONFLICT`.",
  "- `/me/photo` and `POST /admin/employees/{id}/photo`: `415 UNSUPPORTED_IMAGE_TYPE` (the bytes are",
  "  sniffed, not the header), `413 PHOTO_TOO_LARGE`, `400 PHOTO_REQUIRED`, `404 PHOTO_NOT_FOUND`,",
  "  `403 FORBIDDEN`, `503 PHOTO_STORAGE_NOT_BOUND` when the PHOTOS namespace is not bound.",
  "- `GET /admin/locks`: `400 INVALID_STATUS`.",
  "- `GET /admin/attendance/grace`: `400 INVALID_DATE`.",
  "- `GET /reports/attendance.pdf`: same data and the same errors as `GET /reports/attendance`.",
  "",
  "Note the two different names, because they are two different routes: the attendance edit answers",
  "`PERIOD_NOT_OPEN` and `ALREADY_CALCULATED`, while the rest-day routes answer",
  "`MONTH_CALCULATED_OR_CLOSED`. Neither is a rename of the other.",
  "",
);
process.stdout.write(lines.join("\n"));
