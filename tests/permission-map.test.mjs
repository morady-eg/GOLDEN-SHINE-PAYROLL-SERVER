import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import { test } from "node:test";

// The table that keeps the false promise from coming back.
//
// Two things went wrong twice in this review: a key in the catalog that no route checked, and a route
// that checked the key and then checked the role anyway. Both make the permissions screen lie. This
// test reads the code, so neither can return without a failure here.
const run = promisify(execFile);

test("every permission key in the catalog guards at least one handler", async () => {
  const { stdout } = await run("node", ["scripts/permission-map.mjs"], { cwd: new URL("..", import.meta.url).pathname });
  const dead = stdout.match(/مفاتيح من غير أي حارس: \*\*(\d+)\*\*/);
  assert.ok(dead, "the map prints the dead-key count");
  assert.equal(Number(dead[1]), 0, "a key with no guard is a promise the server does not keep:\n" + stdout.split("\n").slice(6, 11).join("\n"));
});

test("no handler gates a key and then gates the role as well", async () => {
  const { stdout } = await run("node", ["scripts/permission-map.mjs"], { cwd: new URL("..", import.meta.url).pathname });
  const line = stdout.match(/حراسات جنبها فحص دور: \*\*(\d+)\*\*(.*)/);
  assert.ok(line, "the map prints the role-check count");
  // The two that remain are behaviour, not guards: the employee who requests for himself, and the
  // branch that picks which key applies (an employee requests, a supervisor confirms).
  assert.equal(Number(line[1]), 2, "a role check next to a permission check is the false promise again:" + (line[2] || ""));
  assert.match(line[2], /createExpense/);
  assert.match(line[2], /createExtraShiftRequest/);
});

test("docs/permissions-map.md matches the code", async () => {
  const { stdout } = await run("node", ["scripts/permission-map.mjs"], { cwd: new URL("..", import.meta.url).pathname });
  const doc = await readFile(new URL("../docs/permissions-map.md", import.meta.url), "utf8");
  assert.equal(doc, stdout, "the file is stale: run `node scripts/permission-map.mjs > docs/permissions-map.md`");
});
