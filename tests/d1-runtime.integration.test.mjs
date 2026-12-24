import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Miniflare } from "miniflare";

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
  await db.prepare(
    "CREATE TABLE d1_payout_concurrency_probe (employee_key TEXT PRIMARY KEY, final_pay_snapshot_key TEXT NOT NULL UNIQUE, actor_key TEXT NOT NULL, idempotency_key TEXT NOT NULL, UNIQUE(actor_key,idempotency_key))"
  ).run();
});

after(async () => {
  await mf.dispose();
});

test("D1 enforces one employee claim, one final-pay snapshot claim and one actor idempotency key", async () => {
  const table = await db.prepare(
    "SELECT sql FROM sqlite_master WHERE type='table' AND name='d1_payout_concurrency_probe'"
  ).first();
  assert.match(table.sql, /employee_key TEXT PRIMARY KEY/);
  assert.match(table.sql, /final_pay_snapshot_key TEXT NOT NULL UNIQUE/);
  assert.match(table.sql, /UNIQUE\(actor_key,idempotency_key\)/);
});

test("rolls back earlier statements when a later statement in one D1 batch fails", async () => {
  const employeeKey = crypto.randomUUID();
  const snapshotKey = crypto.randomUUID();

  await assert.rejects(db.batch([
    db.prepare(
      "INSERT INTO d1_payout_concurrency_probe(employee_key,final_pay_snapshot_key,actor_key,idempotency_key) VALUES(?,?,?,?)"
    ).bind(employeeKey, snapshotKey, "ops-1", "request-1"),
    db.prepare(
      "INSERT INTO d1_payout_concurrency_probe(employee_key,final_pay_snapshot_key,actor_key,idempotency_key) VALUES(?,?,?,?)"
    ).bind(employeeKey, crypto.randomUUID(), "ops-1", "request-2")
  ]));

  const row = await db.prepare(
    "SELECT COUNT(*) AS count FROM d1_payout_concurrency_probe WHERE employee_key=?"
  ).bind(employeeKey).first();
  assert.equal(row?.count, 0);
});

test("allows only one concurrent D1 batch to claim the same employee under different idempotency keys", async () => {
  const employeeKey = crypto.randomUUID();

  const attempts = await Promise.allSettled([
    db.batch([
      db.prepare(
        "INSERT INTO d1_payout_concurrency_probe(employee_key,final_pay_snapshot_key,actor_key,idempotency_key) VALUES(?,?,?,?)"
      ).bind(employeeKey, crypto.randomUUID(), "ops-1", crypto.randomUUID())
    ]),
    db.batch([
      db.prepare(
        "INSERT INTO d1_payout_concurrency_probe(employee_key,final_pay_snapshot_key,actor_key,idempotency_key) VALUES(?,?,?,?)"
      ).bind(employeeKey, crypto.randomUUID(), "ops-1", crypto.randomUUID())
    ])
  ]);

  assert.equal(attempts.filter(x => x.status === "fulfilled").length, 1);
  assert.equal(attempts.filter(x => x.status === "rejected").length, 1);

  const row = await db.prepare(
    "SELECT COUNT(*) AS count FROM d1_payout_concurrency_probe WHERE employee_key=?"
  ).bind(employeeKey).first();
  assert.equal(row?.count, 1);
});

test("allows only one concurrent D1 batch to use the same actor idempotency key", async () => {
  const actorKey = "ops-1";
  const idempotencyKey = crypto.randomUUID();

  const attempts = await Promise.allSettled([
    db.batch([
      db.prepare(
        "INSERT INTO d1_payout_concurrency_probe(employee_key,final_pay_snapshot_key,actor_key,idempotency_key) VALUES(?,?,?,?)"
      ).bind(crypto.randomUUID(), crypto.randomUUID(), actorKey, idempotencyKey)
    ]),
    db.batch([
      db.prepare(
        "INSERT INTO d1_payout_concurrency_probe(employee_key,final_pay_snapshot_key,actor_key,idempotency_key) VALUES(?,?,?,?)"
      ).bind(crypto.randomUUID(), crypto.randomUUID(), actorKey, idempotencyKey)
    ])
  ]);

  assert.equal(attempts.filter(x => x.status === "fulfilled").length, 1);
  assert.equal(attempts.filter(x => x.status === "rejected").length, 1);

  const row = await db.prepare(
    "SELECT COUNT(*) AS count FROM d1_payout_concurrency_probe WHERE actor_key=? AND idempotency_key=?"
  ).bind(actorKey, idempotencyKey).first();
  assert.equal(row?.count, 1);
});
