import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

// The deploy file is part of the contract: a missing binding is a broken deploy that looks like a
// code bug. This reads wrangler.toml and fails when one of the four bindings disappears.
const toml = await readFile(new URL("../wrangler.toml", import.meta.url), "utf8");

test("the deploy file carries the D1 database, the PHOTOS namespace and the cron", () => {
  assert.match(toml, /\[\[d1_databases\]\][\s\S]*?binding\s*=\s*"DB"/, "the D1 binding is named DB");
  assert.match(toml, /database_id\s*=\s*"[0-9a-f-]{36}"/, "the D1 binding has a database id");
  assert.match(toml, /\[\[kv_namespaces\]\][\s\S]*?binding\s*=\s*"PHOTOS"/, "the photo namespace is bound as PHOTOS");
  assert.match(toml, /\[\[kv_namespaces\]\][\s\S]*?id\s*=\s*"[0-9a-f]{32}"/, "the photo namespace has an id");
  assert.match(toml, /\[triggers\][\s\S]*?crons\s*=\s*\["\*\/15 \* \* \* \*"\]/, "the cron still fires every fifteen minutes");
});

test("the FCM service account is named in the header and its value is nowhere in the file", () => {
  assert.match(toml, /FCM_SA/, "the header names the secret a deploy has to set");
  assert.ok(!/"(private_key|client_email|type)"\s*:/.test(toml), "no service account JSON in the repo");
  assert.ok(!/BEGIN PRIVATE KEY/.test(toml), "no private key in the repo");
});
