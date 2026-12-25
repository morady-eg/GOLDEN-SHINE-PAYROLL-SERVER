import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import { test } from "node:test";

// The worklist of database triggers that still decide by role. It has to stay true: the file is
// generated, so a migration that adds or moves a trigger without regenerating fails here.
const run = promisify(execFile);

test("docs/role-triggers.md matches the migrations", async () => {
  const { stdout } = await run("node", ["scripts/role-triggers.mjs"], { cwd: new URL("..", import.meta.url).pathname });
  const doc = await readFile(new URL("../docs/role-triggers.md", import.meta.url), "utf8");
  assert.equal(doc, stdout, "the file is stale: run `node scripts/role-triggers.mjs > docs/role-triggers.md`");
});

test("every role trigger in the list is classified", async () => {
  const { stdout } = await run("node", ["scripts/role-triggers.mjs"], { cwd: new URL("..", import.meta.url).pathname });
  const unclassified = stdout.match(/مش مصنّف: \*\*(\d+)\*\*(.*)/);
  assert.ok(unclassified, "the map prints the unclassified count");
  assert.equal(Number(unclassified[1]), 0, "a trigger with no verdict is a decision nobody made:" + (unclassified[2] || ""));
});
