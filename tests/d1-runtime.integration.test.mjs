import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import { Miniflare } from "miniflare";
import { createPayrollPeriod } from "../src/payroll.ts";
import { closePayrollPeriod } from "../src/payroll-close.ts";
import { freezePayrollRoster } from "../src/payroll-roster.ts";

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
const result = async response => ({status:response.status,body:await response.json()});

before(async () => {
  await db.exec(`CREATE TABLE users(id TEXT PRIMARY KEY,role TEXT NOT NULL,is_active INTEGER NOT NULL,employee_id TEXT); CREATE TABLE employees(id TEXT PRIMARY KEY); CREATE TABLE payroll_periods(id TEXT PRIMARY KEY,month_key TEXT,status TEXT DEFAULT 'open',created_by_user_id TEXT,created_at TEXT DEFAULT CURRENT_TIMESTAMP,closed_by_user_id TEXT,closed_at TEXT,request_id TEXT,close_request_id TEXT); CREATE TABLE payroll_period_employees(id TEXT PRIMARY KEY,employee_id TEXT NOT NULL,payroll_period_id TEXT NOT NULL,UNIQUE(id,employee_id,payroll_period_id)); CREATE TABLE payroll_final_pay_snapshots(id TEXT PRIMARY KEY,payroll_period_id TEXT NOT NULL,payroll_period_employee_id TEXT NOT NULL,employee_id TEXT NOT NULL,net_pay_piasters INTEGER NOT NULL); CREATE TABLE idempotency_keys(id TEXT PRIMARY KEY,actor_user_id TEXT NOT NULL,idempotency_key TEXT NOT NULL,request_hash TEXT NOT NULL,status TEXT NOT NULL,response_json TEXT,completed_at TEXT,UNIQUE(actor_user_id,idempotency_key)); CREATE TABLE user_permission_overrides(user_id TEXT NOT NULL,permission_key TEXT NOT NULL,effect TEXT NOT NULL); CREATE TABLE audit_events(id TEXT PRIMARY KEY,actor_user_id TEXT NOT NULL,actor_role TEXT NOT NULL,action TEXT NOT NULL,target_type TEXT NOT NULL,target_id TEXT NOT NULL,before_json TEXT,after_json TEXT,reason TEXT,request_id TEXT NOT NULL);
`);

  await db.prepare("ALTER TABLE employees ADD COLUMN hired_at TEXT").run();
  await db.prepare("ALTER TABLE employees ADD COLUMN terminated_at TEXT").run();
  await db.prepare("ALTER TABLE employees ADD COLUMN employment_status TEXT NOT NULL DEFAULT 'active'").run();
  await db.prepare(`CREATE TABLE payroll_period_roster (
    payroll_period_id TEXT NOT NULL REFERENCES payroll_periods(id),
    employee_id TEXT NOT NULL REFERENCES employees(id),
    hired_at_snapshot TEXT NOT NULL,
    terminated_at_snapshot TEXT,
    employment_status_snapshot TEXT NOT NULL,
    PRIMARY KEY(payroll_period_id,employee_id)
   )`).run();
  await db.prepare(`CREATE TABLE payroll_period_roster_manifests (
    payroll_period_id TEXT PRIMARY KEY REFERENCES payroll_periods(id),
    roster_frozen_at TEXT NOT NULL,
    roster_employee_count INTEGER NOT NULL CHECK(roster_employee_count>0),
    roster_request_id TEXT NOT NULL UNIQUE,
    created_by_user_id TEXT NOT NULL REFERENCES users(id)
   )`).run();
  await db.prepare(`CREATE TRIGGER trg_test_roster_insert_guard BEFORE INSERT ON payroll_period_roster
   WHEN NOT EXISTS(
    SELECT 1 FROM payroll_periods p JOIN employees e ON e.id=NEW.employee_id
    WHERE p.id=NEW.payroll_period_id AND p.status='open'
     AND NOT EXISTS(SELECT 1 FROM payroll_period_roster_manifests m WHERE m.payroll_period_id=p.id)
     AND e.hired_at=NEW.hired_at_snapshot
     AND e.terminated_at IS NEW.terminated_at_snapshot
     AND e.employment_status=NEW.employment_status_snapshot
     AND e.hired_at<=date(p.month_key||'-01','+1 month','-1 day')
     AND (e.employment_status<>'terminated' OR e.terminated_at>=p.month_key||'-01')
   ) BEGIN SELECT RAISE(ABORT,'PAYROLL_ROSTER_SOURCE_INVALID'); END;`).run();
  await db.prepare(`CREATE TRIGGER trg_test_roster_manifest_guard BEFORE INSERT ON payroll_period_roster_manifests
   WHEN NOT EXISTS(
    SELECT 1 FROM payroll_periods p JOIN users u ON u.id=NEW.created_by_user_id
    WHERE p.id=NEW.payroll_period_id AND p.status='open'
     AND u.role='ops_manager' AND u.is_active=1
     AND NEW.roster_employee_count=(SELECT COUNT(*) FROM payroll_period_roster r WHERE r.payroll_period_id=p.id)
     AND NEW.roster_employee_count>0
   ) BEGIN SELECT RAISE(ABORT,'PAYROLL_ROSTER_FREEZE_INVALID'); END;`).run();
  await db.prepare(`CREATE TRIGGER trg_test_roster_manifest_audit AFTER INSERT ON payroll_period_roster_manifests
   BEGIN
    INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,after_json,request_id)
    SELECT lower(hex(randomblob(16))),NEW.created_by_user_id,u.role,'payroll_roster.frozen',
     'payroll_period_roster_manifests',NEW.payroll_period_id,
     json_object('roster_employee_count',NEW.roster_employee_count,'roster_frozen_at',NEW.roster_frozen_at),NEW.roster_request_id
    FROM users u WHERE u.id=NEW.created_by_user_id;
   END;`).run();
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
  for (const [n,role,employee] of [[1,"ops_manager",null],[2,"ops_manager",null],[3,"gm",null],[4,"deputy_accounts",null]]) {
    await db.prepare("INSERT INTO users(id,role,is_active,employee_id) VALUES(?,?,1,?)").bind(id(n),role,employee).run();
  }

});
after(async () => { await mf.dispose(); });

test("actual payroll-period endpoint succeeds when its INSERT audit trigger adds a D1 change", async () => {
  const first=await result(await createPayrollPeriod(periodReq("period-create-d1-0001"),env,actor(1,"ops_manager")));
  assert.equal(first.status,200,JSON.stringify(first.body));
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


test("a raced idempotency-key reservation cannot close a different payroll period", async () => {
  const periodId=id(21), key="close-race-shared-key-0001";
  await db.prepare("INSERT INTO payroll_periods(id,month_key,status,created_by_user_id,request_id) VALUES(?, '2027-01','open',?,?)")
    .bind(periodId,id(1),"create-period-race-fixture").run();

  // Simulate another request winning the same actor/key reservation after this
  // request's replay check but before its D1 batch starts.
  const racingDb={
    prepare:(...args)=>db.prepare(...args),
    batch:async statements=>{
      await db.prepare("INSERT INTO idempotency_keys(id,actor_user_id,idempotency_key,request_hash,status,response_json,completed_at) VALUES(?,?,?,?,?,?,?)")
        .bind(id(90),id(1),key,"f".repeat(64),"completed",JSON.stringify({ok:true}),"2026-12-24T00:00:00.000Z").run();
      return db.batch(statements);
    }
  };
  const response=await result(await closePayrollPeriod(new Request("https://local.test/admin/payroll-periods/close",{
    method:"POST",headers:{"content-type":"application/json"},
    body:JSON.stringify({period_id:periodId,idempotency_key:key})
  }),{DB:racingDb},actor(1,"ops_manager")));
  assert.equal(response.status,409);
  assert.equal(response.body.error,"IDEMPOTENCY_KEY_REUSED");
  const state=await db.prepare("SELECT status FROM payroll_periods WHERE id=?").bind(periodId).first();
  assert.equal(state.status,"open","a failed idempotency reservation must never close the payroll period");
});


test("actual roster-freeze endpoint persists the eligible roster, manifest, and audit exactly once", async () => {
  const periodId=id(22);
  await db.batch([
    db.prepare("INSERT INTO employees(id,hired_at,employment_status) VALUES(?,?,?)").bind(eid(1),"2026-02-01","active"),
    db.prepare("INSERT INTO employees(id,hired_at,employment_status) VALUES(?,?,?)").bind(eid(2),"2027-01-01","active"),
    db.prepare("INSERT INTO payroll_periods(id,month_key,status,created_by_user_id,request_id) VALUES(?,'2026-12','open',?,?)")
      .bind(periodId,id(1),"roster-period-create-0001")
  ]);
  const makeRequest=(key)=>new Request("https://local.test/admin/payroll-periods/roster",{
    method:"POST",headers:{"content-type":"application/json"},
    body:JSON.stringify({period_id:periodId,idempotency_key:key})
  });
  const first=await result(await freezePayrollRoster(makeRequest("roster-freeze-d1-0001"),env,actor(1,"ops_manager")));
  assert.equal(first.status,201,JSON.stringify(first.body));
  assert.equal(first.body.roster_employee_count,1);
  const rosterRows=await db.prepare("SELECT employee_id FROM payroll_period_roster WHERE payroll_period_id=?").bind(periodId).all();
  assert.deepEqual(rosterRows.results.map(x=>x.employee_id),[eid(1)]);
  const manifest=await db.prepare("SELECT roster_employee_count,created_by_user_id FROM payroll_period_roster_manifests WHERE payroll_period_id=?").bind(periodId).first();
  assert.deepEqual([manifest.roster_employee_count,manifest.created_by_user_id],[1,id(1)]);
  const audit=await db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action='payroll_roster.frozen' AND target_id=?").bind(periodId).first();
  assert.equal(audit.n,1);
  const second=await result(await freezePayrollRoster(makeRequest("roster-freeze-d1-0002"),env,actor(1,"ops_manager")));
  assert.equal(second.status,409);
  assert.equal(second.body.error,"PAYROLL_ROSTER_ALREADY_FROZEN");
  const finalAudit=await db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action='payroll_roster.frozen' AND target_id=?").bind(periodId).first();
  assert.equal(finalAudit.n,1,"a repeated freeze must not create a second manifest audit");
});
