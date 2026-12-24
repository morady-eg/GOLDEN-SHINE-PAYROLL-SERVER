import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import { Miniflare } from "miniflare";
import { createPayrollPeriod, recordManualPayrollDisbursement, listManualPayrollDisbursements } from "../src/payroll.ts";
import { closePayrollPeriod } from "../src/payroll-close.ts";

const mf = new Miniflare({ workers: [{ config: {
  name: "golden-shine-payroll-d1-tests", compatibilityDate: "2026-12-24",
  manifest: { mainModule: "worker.js", modules: { "worker.js": { type: "esm", contents: "export default {};" } } },
  env: { DB: { type: "d1", id: "golden-shine-payroll-local-d1-tests", name: "golden-shine-payroll-local-d1-tests" } }
} }] });
const db = await mf.getD1Database("DB");
const env = { DB: db };
const id = n => "10000000-0000-4000-8000-" + String(n).padStart(12,"0");
const eid = n => "20000000-0000-4000-8000-" + String(n).padStart(12,"0");
const pid = id(20), peid = id(30), sid = id(40);
const actor = (n, role, employeeId=null) => ({userId:id(n),role,employeeId,mustChangePassword:false,tokenVersion:1});
const periodReq = (key, month="2026-12") => new Request("https://local.test/admin/payroll-periods", {
  method:"POST",headers:{"content-type":"application/json"},
  body:JSON.stringify({month_key:month,idempotency_key:key})
});
const req = (snapshot, key, confirm=true) => new Request("https://local.test", {
  method:"POST",headers:{"content-type":"application/json"},
  body:JSON.stringify({final_pay_snapshot_id:snapshot,idempotency_key:key,confirm_received:confirm})
});
const result = async response => ({status:response.status,body:await response.json()});

before(async () => {
  await db.exec(`CREATE TABLE users(id TEXT PRIMARY KEY,role TEXT NOT NULL,is_active INTEGER NOT NULL,employee_id TEXT); CREATE TABLE employees(id TEXT PRIMARY KEY); CREATE TABLE payroll_periods(id TEXT PRIMARY KEY,month_key TEXT,status TEXT DEFAULT 'open',created_by_user_id TEXT,created_at TEXT DEFAULT CURRENT_TIMESTAMP,closed_by_user_id TEXT,closed_at TEXT,request_id TEXT,close_request_id TEXT); CREATE TABLE payroll_period_employees(id TEXT PRIMARY KEY,employee_id TEXT NOT NULL,payroll_period_id TEXT NOT NULL,UNIQUE(id,employee_id,payroll_period_id)); CREATE TABLE payroll_final_pay_snapshots(id TEXT PRIMARY KEY,payroll_period_id TEXT NOT NULL,payroll_period_employee_id TEXT NOT NULL,employee_id TEXT NOT NULL,net_pay_piasters INTEGER NOT NULL); CREATE TABLE idempotency_keys(id TEXT PRIMARY KEY,actor_user_id TEXT NOT NULL,idempotency_key TEXT NOT NULL,request_hash TEXT NOT NULL,status TEXT NOT NULL,response_json TEXT,completed_at TEXT,UNIQUE(actor_user_id,idempotency_key)); CREATE TABLE user_permission_overrides(user_id TEXT NOT NULL,permission_key TEXT NOT NULL,effect TEXT NOT NULL); CREATE TABLE audit_events(id TEXT PRIMARY KEY,actor_user_id TEXT NOT NULL,actor_role TEXT NOT NULL,action TEXT NOT NULL,target_type TEXT NOT NULL,target_id TEXT NOT NULL,before_json TEXT,after_json TEXT,reason TEXT,request_id TEXT NOT NULL);
`);

  await db.prepare(`CREATE TRIGGER trg_test_payroll_period_audit AFTER INSERT ON payroll_periods BEGIN
   INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,before_json,after_json,reason,request_id)
   SELECT lower(hex(randomblob(16))),NEW.created_by_user_id,u.role,'payroll_period.created','payroll_periods',NEW.id,NULL,
    json_object('month_key',NEW.month_key,'status',NEW.status),NULL,NEW.request_id FROM users u WHERE u.id=NEW.created_by_user_id;
  END;`).run();
  await db.prepare(`CREATE TRIGGER trg_test_payroll_period_close_guard BEFORE UPDATE OF status ON payroll_periods
   WHEN NEW.status='closed' AND (
    OLD.status<>'open' OR NEW.close_request_id IS NULL OR NEW.close_request_id=NEW.request_id OR
    NOT EXISTS(SELECT 1 FROM users u WHERE u.id=NEW.closed_by_user_id AND u.role='ops_manager' AND u.is_active=1) OR
    NEW.closed_at IS NULL
   ) BEGIN SELECT RAISE(ABORT,'PAYROLL_PERIOD_CLOSE_REQUEST_REQUIRED'); END;`).run();
  await db.prepare(`CREATE TRIGGER trg_test_payroll_period_close_audit AFTER UPDATE OF status ON payroll_periods
   WHEN OLD.status='open' AND NEW.status='closed' BEGIN
    INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,before_json,after_json,reason,request_id)
    SELECT lower(hex(randomblob(16))),NEW.closed_by_user_id,u.role,'payroll_period.closed','payroll_periods',NEW.id,
     json_object('month_key',OLD.month_key,'status',OLD.status),
     json_object('month_key',NEW.month_key,'status',NEW.status,'closed_at',NEW.closed_at),NULL,NEW.close_request_id
    FROM users u WHERE u.id=NEW.closed_by_user_id;
   END;`).run();
  const migration = (await readFile(new URL("../migrations/0036_manual_payroll_disbursements.sql", import.meta.url), "utf8"))
    .split("\n").filter(line => { const t=line.trimStart(); return !t.startsWith("--") && !/^PRAGMA\s+foreign_keys\s*=/i.test(t); }).join("\n");
  const statements = migration.split(/(?=^CREATE (?:TABLE|INDEX|TRIGGER)\b)/m).map(x => x.trim()).filter(Boolean);
  for (const statement of statements) await db.prepare(statement).run();
  for (const [n,role,employee] of [[1,"ops_manager",null],[2,"ops_manager",null],[3,"gm",null],[4,"deputy_accounts",null]]) {
    await db.prepare("INSERT INTO users(id,role,is_active,employee_id) VALUES(?,?,1,?)").bind(id(n),role,employee).run();
  }
  for (const n of [1,2]) await db.prepare("INSERT INTO employees(id) VALUES(?)").bind(eid(n)).run();
  await db.prepare("INSERT INTO payroll_periods(id) VALUES(?)").bind(pid).run();
  await db.prepare("INSERT INTO payroll_period_employees(id,employee_id,payroll_period_id) VALUES(?,?,?)").bind(peid,eid(1),pid).run();
  await db.prepare("INSERT INTO payroll_final_pay_snapshots(id,payroll_period_id,payroll_period_employee_id,employee_id,net_pay_piasters) VALUES(?,?,?,?,?)").bind(sid,pid,peid,eid(1),11986).run();
});
after(async () => { await mf.dispose(); });

test("actual payroll-period endpoint succeeds when its INSERT audit trigger adds a D1 change", async () => {
  const first=await result(await createPayrollPeriod(periodReq("period-create-d1-0001"),env,actor(1,"ops_manager")));
  assert.equal(first.status,201,JSON.stringify(first.body));
  assert.equal(first.body.period.month_key,"2026-12");
  const audit=await db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action='payroll_period.created' AND target_id=?").bind(first.body.period.id).first();
  assert.equal(audit.n,1);
  const replay=await result(await createPayrollPeriod(periodReq("period-create-d1-0001"),env,actor(1,"ops_manager")));
  assert.equal(replay.status,200);
  assert.equal(replay.body.period.id,first.body.period.id);
  const closed=await result(await closePayrollPeriod(new Request("https://local.test/admin/payroll-periods/close",{
    method:"POST",headers:{"content-type":"application/json"},
    body:JSON.stringify({period_id:first.body.period.id,idempotency_key:"period-close-d1-0001"})
  }),env,actor(1,"ops_manager")));
  assert.equal(closed.status,200,JSON.stringify(closed.body));
  assert.equal(closed.body.period.status,"closed");
  const closeAudit=await db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action='payroll_period.closed' AND target_id=?").bind(first.body.period.id).first();
  assert.equal(closeAudit.n,1);
});

test("actual payout endpoint records snapshot amount and exactly one audit event", async () => {
  const r=await result(await recordManualPayrollDisbursement(req(sid,"manual-pay-req-0001"),env,actor(1,"ops_manager")));
  assert.equal(r.status,201,JSON.stringify(r.body)); assert.equal(r.body.disbursement.amount_piasters,11986);
  const audit=await db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action='payroll.manual_disbursement.recorded' AND target_id=?").bind(r.body.disbursement.id).first();
  assert.equal(audit.n,1);
});
test("same idempotency key replays the original response without a second payout", async () => {
  const a=await result(await recordManualPayrollDisbursement(req(sid,"manual-pay-req-0001"),env,actor(1,"ops_manager")));
  const b=await result(await recordManualPayrollDisbursement(req(sid,"manual-pay-req-0001"),env,actor(1,"ops_manager")));
  assert.equal(a.status,200);assert.equal(b.status,200);assert.equal(a.body.disbursement.id,b.body.disbursement.id);
  const c=await db.prepare("SELECT COUNT(*) AS n FROM payroll_manual_disbursements WHERE final_pay_snapshot_id=?").bind(sid).first();assert.equal(c.n,1);
});
test("idempotency key reuse with changed payload is rejected", async () => {
  const otherSnapshot=id(43),otherPe=id(33);
  await db.prepare("INSERT INTO payroll_period_employees(id,employee_id,payroll_period_id) VALUES(?,?,?)").bind(otherPe,eid(2),pid).run();
  await db.prepare("INSERT INTO payroll_final_pay_snapshots(id,payroll_period_id,payroll_period_employee_id,employee_id,net_pay_piasters) VALUES(?,?,?,?,7000)").bind(otherSnapshot,pid,otherPe,eid(2)).run();
  const r=await result(await recordManualPayrollDisbursement(req(otherSnapshot,"manual-pay-req-0001"),env,actor(1,"ops_manager")));
  assert.equal(r.status,409);assert.equal(r.body.error,"IDEMPOTENCY_KEY_REUSED");
});
test("a different key and concurrent requests cannot pay one snapshot twice", async () => {
  const snapshot=id(41),employee=eid(2),pe=id(31);
  await db.prepare("INSERT INTO payroll_period_employees(id,employee_id,payroll_period_id) VALUES(?,?,?)").bind(pe,employee,pid).run();
  await db.prepare("INSERT INTO payroll_final_pay_snapshots(id,payroll_period_id,payroll_period_employee_id,employee_id,net_pay_piasters) VALUES(?,?,?,?,5000)").bind(snapshot,pid,pe,employee).run();
  const results=await Promise.all([
    recordManualPayrollDisbursement(req(snapshot,"concurrent-pay-req-01"),env,actor(1,"ops_manager")),
    recordManualPayrollDisbursement(req(snapshot,"concurrent-pay-req-02"),env,actor(2,"ops_manager"))
  ]);
  assert.deepEqual(results.map(x=>x.status).sort(),[201,409]);
  const c=await db.prepare("SELECT COUNT(*) AS n FROM payroll_manual_disbursements WHERE final_pay_snapshot_id=?").bind(snapshot).first();assert.equal(c.n,1);
  const duplicate=await recordManualPayrollDisbursement(req(snapshot,"another-pay-req-0001"),env,actor(2,"ops_manager"));
  assert.equal(duplicate.status,409);
});
test("GM cannot record payout and self-linked Ops cannot pay their own employee", async () => {
  const gm=await recordManualPayrollDisbursement(req(sid,"gm-pay-req-00001"),env,actor(3,"gm"));assert.equal(gm.status,403);
  const self=id(5),selfSnapshot=id(44),selfPe=id(34);
  await db.prepare("INSERT INTO users(id,role,is_active,employee_id) VALUES(?,'ops_manager',1,?)").bind(self,eid(1)).run();
  await db.prepare("INSERT INTO payroll_period_employees(id,employee_id,payroll_period_id) VALUES(?,?,?)").bind(selfPe,eid(1),pid).run();
  await db.prepare("INSERT INTO payroll_final_pay_snapshots(id,payroll_period_id,payroll_period_employee_id,employee_id,net_pay_piasters) VALUES(?,?,?,?,3000)").bind(selfSnapshot,pid,selfPe,eid(1)).run();
  const denied=await recordManualPayrollDisbursement(req(selfSnapshot,"self-pay-req-00001"),env,actor(5,"ops_manager",eid(1)));assert.equal(denied.status,403);
});
test("zero net pay and missing receipt confirmation are rejected", async () => {
  const snapshot=id(42),employee=eid(2),pe=id(32);
  await db.prepare("INSERT INTO payroll_period_employees(id,employee_id,payroll_period_id) VALUES(?,?,?)").bind(pe,employee,pid).run();
  await db.prepare("INSERT INTO payroll_final_pay_snapshots(id,payroll_period_id,payroll_period_employee_id,employee_id,net_pay_piasters) VALUES(?,?,?,?,0)").bind(snapshot,pid,pe,employee).run();
  const zero=await result(await recordManualPayrollDisbursement(req(snapshot,"zero-pay-req-00001"),env,actor(1,"ops_manager")));
  assert.equal(zero.status,409);assert.equal(zero.body.error,"PAYROLL_NET_PAY_NOT_DISBURSABLE");
  const no=await recordManualPayrollDisbursement(req(snapshot,"no-confirm-req-0001",false),env,actor(1,"ops_manager"));assert.equal(no.status,400);
});
test("GM and deputy payout reads omit the recording actor identity", async () => {
  const url=new URL("https://local.test/?period_id="+pid);
  for (const a of [actor(3,"gm"),actor(4,"deputy_accounts")]) {
    const r=await result(await listManualPayrollDisbursements(url,env,a));
    assert.equal(r.status,200);assert.equal(r.body.disbursements.length,2);
    for(const row of r.body.disbursements) assert.equal("recorded_by_user_id" in row,false);
  }
});
