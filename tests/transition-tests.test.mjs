import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import { test } from "node:test";

// Every trigger that decides whether a status change is allowed has to be walked by a handler test.
// This is coverage, not proof: the behaviour itself is proven inside the test it names.
const run = promisify(execFile);

test("every transition gate names a test that exists", async () => {
  const { stdout } = await run("node", ["scripts/transition-tests.mjs"], { cwd: new URL("..", import.meta.url).pathname });
  assert.ok(!stdout.includes("**مفقود**"), "a transition gate with no test file:\n" + stdout);
});

test("docs/transition-tests.md matches the list", async () => {
  const { stdout } = await run("node", ["scripts/transition-tests.mjs"], { cwd: new URL("..", import.meta.url).pathname });
  const doc = await readFile(new URL("../docs/transition-tests.md", import.meta.url), "utf8");
  assert.equal(doc, stdout, "the file is stale: run `node scripts/transition-tests.mjs > docs/transition-tests.md`");
});
