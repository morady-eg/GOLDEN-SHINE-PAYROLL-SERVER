import { beforeAll, describe, expect, it } from "vitest";
import { env } from "cloudflare:workers";
import { applyD1Migrations } from "cloudflare:test";

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  await env.DB.prepare(`
    CREATE TABLE d1_batch_atomicity_probe (
      employee_key TEXT PRIMARY KEY,
      request_key TEXT NOT NULL UNIQUE,
      marker TEXT NOT NULL
    )
  `).run();
});

describe("Cloudflare D1 runtime: payroll concurrency primitives", () => {
  it("applies the complete migration set and preserves both one-payout constraints", async () => {
    const payout = await env.DB.prepare(
      "SELECT sql FROM sqlite_master WHERE type='table' AND name='payroll_manual_disbursements'"
    ).first();
    expect(payout?.sql).toContain("final_pay_snapshot_id TEXT NOT NULL UNIQUE");
    expect(payout?.sql).toContain("UNIQUE(payroll_period_employee_id)");

    const idempotency = await env.DB.prepare(
      "SELECT sql FROM sqlite_master WHERE type='table' AND name='idempotency_keys'"
    ).first();
    expect(idempotency?.sql).toContain("UNIQUE(actor_user_id, idempotency_key)");
  });

  it("rolls back earlier statements when a later statement in the same D1 batch fails", async () => {
    const employeeKey = crypto.randomUUID();
    const requestKey = crypto.randomUUID();

    await expect(env.DB.batch([
      env.DB.prepare(
        "INSERT INTO d1_batch_atomicity_probe(employee_key,request_key,marker) VALUES(?,?,?)"
      ).bind(employeeKey, requestKey, "must-roll-back"),
      env.DB.prepare(
        "INSERT INTO d1_batch_atomicity_probe(employee_key,request_key,marker) VALUES(?,?,?)"
      ).bind(employeeKey, crypto.randomUUID(), "duplicate-employee")
    ])).rejects.toBeTruthy();

    const row = await env.DB.prepare(
      "SELECT COUNT(*) AS count FROM d1_batch_atomicity_probe WHERE employee_key=?"
    ).bind(employeeKey).first();
    expect(row?.count).toBe(0);
  });

  it("allows only one concurrent D1 batch to claim the same employee payout key", async () => {
    const employeeKey = crypto.randomUUID();
    const firstRequest = crypto.randomUUID();
    const secondRequest = crypto.randomUUID();

    const attempts = await Promise.allSettled([
      env.DB.batch([
        env.DB.prepare(
          "INSERT INTO d1_batch_atomicity_probe(employee_key,request_key,marker) VALUES(?,?,?)"
        ).bind(employeeKey, firstRequest, "first")
      ]),
      env.DB.batch([
        env.DB.prepare(
          "INSERT INTO d1_batch_atomicity_probe(employee_key,request_key,marker) VALUES(?,?,?)"
        ).bind(employeeKey, secondRequest, "second")
      ])
    ]);

    expect(attempts.filter(x => x.status === "fulfilled")).toHaveLength(1);
    expect(attempts.filter(x => x.status === "rejected")).toHaveLength(1);

    const row = await env.DB.prepare(
      "SELECT COUNT(*) AS count FROM d1_batch_atomicity_probe WHERE employee_key=?"
    ).bind(employeeKey).first();
    expect(row?.count).toBe(1);
  });
});
