import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PASSWORD_ITERATIONS, sessionLifetimeMs } from "../src/identity.ts";

test("new and changed passwords use the approved PBKDF2 work factor", () => {
  assert.equal(PASSWORD_ITERATIONS, 310000);
});

test("employee sessions receive a 30-day absolute lifetime", () => {
  assert.equal(sessionLifetimeMs("employee"), 30 * 86400000);
});

test("administrative sessions receive a 7-day absolute lifetime", () => {
  for (const role of ["general_supervisor", "gm", "deputy_accounts", "ops_manager"]) {
    assert.equal(sessionLifetimeMs(role), 7 * 86400000);
  }
});


test("new user creation uses the same PBKDF2 work factor as password changes", async () => {
  const source = await readFile(new URL("../src/users.ts", import.meta.url), "utf8");
  assert.ok(source.includes("iterations:PASSWORD_ITERATIONS"));
  assert.ok(source.includes("hash:`pbkdf2-sha256$${PASSWORD_ITERATIONS}$`+b64(bits)"));
  assert.ok(!source.includes("iterations:100000"));
});
