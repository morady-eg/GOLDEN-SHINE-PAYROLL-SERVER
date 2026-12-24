import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Miniflare } from "miniflare";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const migrationsDir = path.join(root, "migrations");
const mf = new Miniflare({
  workers: [{
    config: {
      name: "golden-shine-payroll-d1-tests",
      compatibilityDate: "2026-12-24",
      manifest: {
        mainModule: "worker.js",
        modules: {
          "worker.js": { type: "esm", contents: "export default {};" }
        }
      },
      env: {
        DB: { type: "d1", id: "golden-shine-payroll-local-d1-tests", name: "golden-shine-payroll-local-d1-tests" }
      }
    }
  }]
});
const db = await mf.getD1Database("DB");

before(async () => {
  const files = (await readdir(migrationsDir))
    .filter(name => /^\d+_.*\.sql$/.test(name))
    .sort((a, b) => Number(a.split("_")[0]) - Number(b.split("_")[0]));
  assert.ok(files.length > 0, "migration files must be present");
  for (const file of files) {
    const source = await readFile(path.join(migrationsDir, file), "utf8");
    const sql = source.split("\n")
      .filter(line => {
        const trimmed = line.trimStart();
        return !trimmed.startsWith("--") && !/^PRAGMA\\s+foreign_keys\\s*=/i.test(trimmed);
      })
      .join("\n");
    await db.exec(sql);
  }
  await db.prepare("CREATE TABLE d1_batch_atomicity_probe (employee_key TEXT PRIMARY KEY, request_key TEXT NOT NULL UNIQUE, marker TEXT NOT NULL)").run();
});

after(async () => {
  await mf.dispose();
});

test("applies all migrations and retains the one-payout and idempotency unique constraints", async () => {
  const payout = await db.prepare(
    "SELECT sql FROM sqlite_master WHERE type='table' AND name='payroll_manual_disbursements'"
  ).first();
  assert.ok(payout?.sql);
  assert.match(payout.sql, /final_pay_snapshot_id TEXT NOT NULL UNIQUE/);
  assert.match(payout.sql, /UNIQUE\(payroll_period_employee_id\)/);

  const idempotency = await db.prepare(
    "SELECT sql FROM sqlite_master WHERE type='table' AND name='idempotency_keys'"
  ).first();
  assert.ok(idempotency?.sql);
  assert.match(idempotency.sql, /UNIQUE\(actor_user_id, idempotency_key\)/);
});

test("rolls back earlier statements when a later statement in one D1 batch fails", async () => {
  const employeeKey = crypto.randomUUID();
  const requestKey = crypto.randomUUID();

  await assert.rejects(db.batch([
    db.prepare(
      "INSERT INTO d1_batch_atomicity_probe(employee_key,request_key,marker) VALUES(?,?,?)"
    ).bind(employeeKey, requestKey, "must-roll-back"),
    db.prepare(
      "INSERT INTO d1_batch_atomicity_probe(employee_key,request_key,marker) VALUES(?,?,?)"
    ).bind(employeeKey, crypto.randomUUID(), "duplicate-employee")
  ]));

  const row = await db.prepare(
    "SELECT COUNT(*) AS count FROM d1_batch_atomicity_probe WHERE employee_key=?"
  ).bind(employeeKey).first();
  assert.equal(row?.count, 0);
});

test("allows only one concurrent D1 batch to claim the same employee payout key", async () => {
  const employeeKey = crypto.randomUUID();
  const firstRequest = crypto.randomUUID();
  const secondRequest = crypto.randomUUID();

  const attempts = await Promise.allSettled([
    db.batch([
      db.prepare(
        "INSERT INTO d1_batch_atomicity_probe(employee_key,request_key,marker) VALUES(?,?,?)"
      ).bind(employeeKey, firstRequest, "first")
    ]),
    db.batch([
      db.prepare(
        "INSERT INTO d1_batch_atomicity_probe(employee_key,request_key,marker) VALUES(?,?,?)"
      ).bind(employeeKey, secondRequest, "second")
    ])
  ]);

  assert.equal(attempts.filter(x => x.status === "fulfilled").length, 1);
  assert.equal(attempts.filter(x => x.status === "rejected").length, 1);

  const row = await db.prepare(
    "SELECT COUNT(*) AS count FROM d1_batch_atomicity_probe WHERE employee_key=?"
  ).bind(employeeKey).first();
  assert.equal(row?.count, 1);
});
