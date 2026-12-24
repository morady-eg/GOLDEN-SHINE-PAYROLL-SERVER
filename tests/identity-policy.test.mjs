import test from "node:test";
import assert from "node:assert/strict";
import { PASSWORD_ITERATIONS, sessionLifetimeMs } from "../src/identity.ts";

test("new and changed passwords use the approved PBKDF2 work factor", () => {
  assert.equal(PASSWORD_ITERATIONS, 100000);
});

test("employee sessions receive a 30-day absolute lifetime", () => {
  assert.equal(sessionLifetimeMs("employee"), 30 * 86400000);
});

test("administrative sessions receive a 7-day absolute lifetime", () => {
  for (const role of ["general_supervisor", "gm", "deputy_accounts", "ops_manager"]) {
    assert.equal(sessionLifetimeMs(role), 7 * 86400000);
  }
});
