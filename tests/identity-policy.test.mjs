import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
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

const usersSource = await readFile(new URL("../src/users.ts", import.meta.url), "utf8");
const identitySource = await readFile(new URL("../src/identity.ts", import.meta.url), "utf8");
const deviceMigration = await readFile(new URL("../migrations/0054_device_decision_audit.sql", import.meta.url), "utf8");

test("new user creation uses the shared PBKDF2 work factor", () => {
  assert.match(usersSource, /PASSWORD_ITERATIONS/);
  assert.doesNotMatch(usersSource, /iterations:100000/);
});

test("device decisions write an audit row only when the state change succeeds", () => {
  const start = identitySource.indexOf("export async function decideDevice");
  assert.notEqual(start, -1);
  const source = identitySource.slice(start);
  assert.match(source, /"device\."\+decision/);
  assert.match(source, /WHERE changes\(\)>0/);
});
