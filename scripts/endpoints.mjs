// Regenerates docs/endpoints.md from the route table in src/index.ts and from the handlers
// themselves: who each one lets in, the fields it reads off the request, and the codes it answers
// with. Run `node scripts/endpoints.mjs > docs/endpoints.md` after adding a route, or run the test
// (`tests/endpoints-doc.test.mjs`), which fails when the file and the code disagree.
import { readFile, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const normalise = (path) =>
  path
    .replaceAll("\\/", "/")
    .replace(/\[0-9a-f-\]\{36\}/g, "{id}")
    .replace(/\\d\{4\}-\(0\[1-9\]\|1\[0-2\]\)/g, "{month}");

// Every function in src/, so a route can be credited with the codes its helpers answer too: a
// handler that hands the work to `readPhoto` still refuses with the codes `readPhoto` returns.
async function loadFunctions() {
  const functions = new Map();
  for (const file of (await readdir("src")).filter((name) => name.endsWith(".ts"))) {
    const text = await readFile("src/" + file, "utf8");
    const starts = [...text.matchAll(/^(?:export )?(?:async )?function (\w+)\(/gm), ...text.matchAll(/^(?:export )?const (\w+)\s*=\s*(?:async\s*)?\(/gm)];
    starts.sort((a, b) => a.index - b.index);
    for (let index = 0; index < starts.length; index += 1) {
      const start = starts[index];
      const end = index + 1 < starts.length ? starts[index + 1].index : text.length;
      functions.set(start[1], { file, body: text.slice(start.index, end) });
    }
  }
  return functions;
}

// A handler's own body, its first permission guard, the codes it and its helpers return, and the
// request fields it reads. The body runs to the next top-level function.
async function loadHandlers(functions) {
  const handlers = new Map();
  for (const [name, entry] of functions) {
    if (!/^(?:export )?async function/.test(entry.body)) continue;
    const body = entry.body;
    const guard = /if\((.*?)\)\s*return json\(\{error:"FORBIDDEN"\},403\)/s.exec(body);
    const codes = new Set();
    const helperFields = new Set();
    const seen = new Set([name]);
    let frontier = [name];
    for (let depth = 0; depth < 4 && frontier.length; depth += 1) {
      const next = [];
      for (const current of frontier) {
        const source = functions.get(current)?.body || "";
        for (const match of source.matchAll(/error:"([A-Z][A-Z0-9_]+)"/g)) codes.add(match[1]);
        // A helper that takes the parsed body as `d` reads request fields too.
        if (current !== name && /function \w+\(\s*d\s*[:,)]/.test(source)) {
          for (const match of source.matchAll(/\bd\.([a-z][a-z0-9_]*)\b/g)) helperFields.add(match[1]);
        }
        for (const call of source.matchAll(/\b([a-zA-Z_]\w*)\(/g)) {
          const callee = call[1];
          if (functions.has(callee) && !seen.has(callee)) {
            seen.add(callee);
            next.push(callee);
          }
        }
      }
      frontier = next;
    }
    // Request fields only: `d.` counts when `d` was parsed off the request, and never when the
    // handler uses `d` as a table alias in SQL (which is how `d.created_at` leaked in before).
    const parsed = /\bd\s*=\s*await\s+\w+\(/.test(body) || /await\s+req\.json\(\)/.test(body);
    const fields = new Set();
    if (parsed) for (const match of body.matchAll(/\bd\.([a-z][a-z0-9_]*)\b/g)) fields.add(match[1]);
    for (const named of ["body", "input", "payload"]) {
      if (!new RegExp(`(?:const|let)\\s+${named}\\s*=`).test(body)) continue;
      for (const match of body.matchAll(new RegExp(`\\b${named}\\.([a-z][a-z0-9_]*)\\b`, "g"))) fields.add(match[1]);
    }
    for (const match of body.matchAll(/searchParams\.get\("(\w+)"\)/g)) fields.add(match[1]);
    for (const field of helperFields) fields.add(field);
    handlers.set(name, { file: entry.file, body, guard: guard ? guard[1].replace(/\s+/g, " ") : "", codes: [...codes].sort(), fields: [...fields].sort() });
  }
  return handlers;
}

function who(guard, functions, file, body = "") {
  if (!guard) return "any signed-in session";
  const rolesOf = (list) => [...list.matchAll(/"([a-z_]+)"/g)].map((match) => `\`${match[1]}\``).join("/");
  // `refuse when neither the permission nor one of these roles` is a permission OR a role.
  const either = /!\(await \w+\(env,actor,"([a-z][a-z_.]+)"\)\)\s*&&\s*!\[([^\]]+)\]\.includes\(actor\.role\)/.exec(guard);
  if (either) return `\`${either[1]}\` or ${rolesOf(either[2])}`;
  // `refuse unless the role is one of these AND the permission is held` is a role WITH a permission.
  const both = /!\[([^\]]+)\]\.includes\(actor\.role\)\s*\|\|\s*!\(await \w+\(env,actor,"([a-z][a-z_.]+)"\)\)/.exec(guard);
  if (both) return `${rolesOf(both[1])} with \`${both[2]}\``;
  const parts = [];
  for (const roles of guard.matchAll(/!\[([^\]]+)\]\.includes\(actor\.role\)/g)) {
    const list = [...roles[1].matchAll(/"(\w+)"/g)].map((match) => `\`${match[1]}\``);
    if (list.length) parts.push(list.join(" or "));
  }
  for (const role of guard.matchAll(/actor\.role\s*!==?\s*"(\w+)"/g)) parts.push(`\`${role[1]}\``);
  for (const permission of guard.matchAll(/"([a-z][a-z_.]+)"\)\)/g)) parts.push(`\`${permission[1]}\``);
  for (const permission of guard.matchAll(/has\(env,actor,"([a-z_.]+)"\)/g)) parts.push(`\`${permission[1]}\``);
  if (/canSee\(env,actor\)/.test(guard)) {
    // `canSee` is a helper in the same file: read what it actually asks for.
    const helper = functions.get("canSee")?.file === file ? functions.get("canSee").body : "";
    const roles = /\[([^\]]+)\]\.includes\(actor\.role\)/.exec(helper);
    const roleList = roles ? [...roles[1].matchAll(/"([a-z_]+)"/g)].map((match) => `\`${match[1]}\``).join(" or ") : "";
    const permission = /includes\("([a-z][a-z_.]+)"\)/.exec(helper.slice(helper.indexOf("loadPermissions")));
    const requirement = permission ? ` with \`${permission[1]}\`` : "";
    parts.push(roleList ? `${roleList}${requirement} (the \`canSee\` check)` : "the roles `canSee` allows");
  }
  const named = [...new Set(parts)].join(" + ");
  if (named) return /\bself\b/.test(guard) ? `his own record, or ${named}` : named;
  // A guard that leans on a local computed just above it: read the roles and permissions out of
  // the local's definition instead of printing the identifier.
  const pairs = new Set();
  for (const match of body.matchAll(/role\s*===\s*"(\w+)"\s*\?\s*await\s+\w+\(env,actor,"([a-z][a-z_.]+)"\)/g)) {
    pairs.add(`\`${match[1]}\` with \`${match[2]}\``);
  }
  for (const match of body.matchAll(/\[((?:"\w+"\s*,?\s*)+)\]\.includes\((?:actor\.)?role\)\s*&&\s*await\s+\w+\(env,actor,"([a-z][a-z_.]+)"\)/g)) {
    const roles = [...match[1].matchAll(/"([a-z_]+)"/g)].map((inner) => `\`${inner[1]}\``).join("/");
    pairs.add(`${roles} with \`${match[2]}\``);
  }
  if (pairs.size) return `${[...pairs].join(" or ")} (the handler's own check)`;
  // A guard that is really an input check, not a permission check, means any session may call it.
  return guard.length > 80 || guard.includes("INVALID_") ? "any signed-in session" : `\`${guard.slice(0, 120)}\``;
}

// A guard inside the handler that tests a value the route pattern already constrains can never be
// reached over HTTP: the router rejects the request first. The codes it returns are listed, and
// marked, because a caller will never see them. The router answers its own 404 NOT_FOUND instead.
function unreachableCodes(route, entry) {
  const codes = new Set();
  if (!entry) return codes;
  const constrained = [];
  if (route.path.includes("{month}")) constrained.push(/monthOk\(|\bmonth\b/);
  if (route.path.includes("{id}")) constrained.push(/idOk\(/);
  if (!constrained.length) return codes;
  // Only a condition that tests nothing but the constrained value counts: `!idOk(id)||!weekdayOk(x)`
  // still reaches its handler when the id is fine, so its code is not unreachable.
  const pure = /^\s*!?(?:monthOk|idOk)\(\w+\)\s*$/;
  for (const match of entry.body.matchAll(/if\(([^\n]*?)\)\s*return json\(\{error:"([A-Z][A-Z0-9_]+)"\},\s*\d+\)/g)) {
    const [, condition, code] = match;
    const parts = condition.split("||").map((part) => part.trim()).filter(Boolean);
    if (!parts.length || !parts.every((part) => pure.test(part))) continue;
    if (constrained.some((pattern) => pattern.test(condition))) codes.add(code);
  }
  return codes;
}

// The route table, in the order the router tries it, with the two gates that sit in the middle of
// it: a forced password change, and the ops-only tail.
async function loadRoutes() {
  const index = await readFile("src/index.ts", "utf8");
  const routes = [];
  let gate = "public";
  for (const line of index.split("\n")) {
    if (/const session=await requireSession/.test(line)) gate = "session";
    if (line.includes("session.mustChangePassword")) gate = "password-change";
    if (/session\.role!=="ops_manager"/.test(line)) gate = "ops-tail";
    const methods = [
      ...[...line.matchAll(/request\.method==="(\w+)"/g)].map((match) => match[1]),
      ...[...line.matchAll(/\[((?:"\w+"\s*,?\s*)+)\]\.includes\(request\.method\)/g)].flatMap((match) =>
        [...match[1].matchAll(/"(\w+)"/g)].map((inner) => inner[1]),
      ),
    ];
    if (!methods.length) continue;
    const paths = [
      ...[...line.matchAll(/url\.pathname==="([^"]+)"/g)].map((match) => match[1]),
      ...[...line.matchAll(/\/\^(.+?)\$\/[a-z]*\.test\(url\.pathname\)/g)].map((match) => normalise(match[1])),
    ];
    if (!paths.length) continue;
    const handler = /return await (\w+)\(/.exec(line);
    const query = [...line.matchAll(/searchParams\.get\("(\w+)"\)/g)].map((match) => match[1]);
    for (const path of paths) {
      for (const method of methods) routes.push({ method, path, handler: handler ? handler[1] : "inline", gate, query });
    }
  }
  return routes;
}

export async function render() {
  const [routes, notes] = await Promise.all([
    loadRoutes(),
    readFile("docs/endpoints.notes.md", "utf8").catch(() => ""),
  ]);
  const functions = await loadFunctions();
  const handlers = await loadHandlers(functions);
  const lines = [
    "# Endpoints",
    "",
    "Every route the server answers: who may call it, what it reads off the request, and what it",
    "refuses with. Generated from the route table in `src/index.ts` and the handlers in `src/`: run",
    "`node scripts/endpoints.mjs > docs/endpoints.md` after adding a route. `tests/endpoints-doc.test.mjs`",
    "fails when this file and the code disagree, so it cannot drift.",
    "",
    "`Who` comes from the handler's first permission guard, and from where the route sits in the",
    "router: `password-change` means the route is reachable while a forced password change is still",
    "pending, `ops-tail` means the router already refused everyone but `ops_manager` before the",
    "handler ran. `Reads` lists the body or query fields the handler touches. `Refuses` lists the",
    "error codes the handler returns itself, and marks one `(unreachable)` when the route pattern",
    "already rejects that value before the handler runs, so a caller never sees it: the request falls",
    "through the route table and gets the router's own answer instead, `403 FORBIDDEN` below the ops",
    "tail and `404 NOT_FOUND` for an `ops_manager`; `401 UNAUTHORIZED` (no session), `403 FORBIDDEN`",
    "(permission) and `500 INTERNAL_ERROR` (an unhandled failure, with a request id) are common to",
    "every route below the session check and are not repeated in each row.",
    "",
    "| Method | Path | Handler | Who | Reads | Refuses |",
    "| --- | --- | --- | --- | --- | --- |",
  ];
  for (const route of routes) {
    const entry = handlers.get(route.handler);
    const handler = entry ? `\`${route.handler}\` (${entry.file})` : `\`${route.handler}\``;
    const gate =
      route.gate === "ops-tail"
        ? "`ops_manager` only (router gate before the handler)"
        : route.gate === "public"
          ? "anyone, no session"
          : `${entry ? who(entry.guard, functions, entry.file, entry.body) : "any signed-in session"}${route.gate === "password-change" ? " + reachable mid password change" : ""}`;
    const fields = [...new Set([...(entry?.fields || []), ...route.query])].sort();
    const reads = fields.length ? fields.map((field) => `\`${field}\``).join(" ") : "—";
    const unreachable = unreachableCodes(route, entry);
    const refuses = entry && entry.codes.length ? entry.codes.map((code) => (unreachable.has(code) ? `\`${code}\` (unreachable)` : `\`${code}\``)).join(" ") : "—";
    lines.push(`| ${route.method} | \`${route.path}\` | ${handler} | ${gate} | ${reads} | ${refuses} |`);
  }
  lines.push("", "## Notes", "", notes.trim(), "");
  return lines.join("\n");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.stdout.write(await render());
}
