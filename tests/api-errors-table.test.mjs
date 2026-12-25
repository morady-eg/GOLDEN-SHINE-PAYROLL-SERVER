import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { test } from "node:test";

// One rule for error codes: a code means one thing and comes back with one HTTP status, and every
// code the codebase can return is written down in docs/api-errors.md. A new code has to be registered.
test("every error code in src is registered in docs/api-errors.md with one status", async () => {
  const doc = await readFile(new URL("../docs/api-errors.md", import.meta.url), "utf8");
  const registered = new Set([...doc.matchAll(/`([A-Z][A-Z0-9_]+)`/g)].map((match) => match[1]));
  const found = new Map();
  for (const file of (await readdir(new URL("../src", import.meta.url))).filter((name) => name.endsWith(".ts"))) {
    const text = await readFile(new URL("../src/" + file, import.meta.url), "utf8");
    for (const match of text.matchAll(/error:"([A-Z][A-Z0-9_]+)"\}\s*,\s*(\d{3})/g)) {
      const code = match[1], status = match[2];
      const seen = found.get(code);
      assert.ok(!seen || seen === status, `${code} returns both ${seen} and ${status} (${file})`);
      found.set(code, status);
    }
  }
  const missing = [...found.keys()].filter((code) => !registered.has(code)).sort();
  assert.deepEqual(missing, [], "codes missing from docs/api-errors.md: " + missing.join(", "));
  assert.ok(found.size > 150, "the table covers the whole codebase");
});
