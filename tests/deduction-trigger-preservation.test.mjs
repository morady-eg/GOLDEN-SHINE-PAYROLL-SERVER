import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { after, before, test } from "node:test";
import { Miniflare } from "miniflare";

// A migration that recreates a trigger must copy the LIVE definition and add to it. The failure this
// file exists to prevent: rebuilding trg_deduction_cap_update from 0034 dropped the lateness
// reservation block and the salary-cap block that 0042 had added, which would have let an update walk
// a deduction past the salary cap or before the lateness reservations were ready.
//
// So this test reads the definitions out of sqlite_master after the whole chain has run and asserts
// the money guards are still there, block by block.
const mf=new Miniflare({workers:[{config:{
 name:"deduction-triggers",compatibilityDate:"2026-12-24",
 manifest:{mainModule:"worker.js",modules:{"worker.js":{type:"esm",contents:"export default {};"}}},
 env:{DB:{type:"d1",id:"deduction-triggers",name:"deduction-triggers"}}
}}]});
const db=await mf.getD1Database("DB");
async function applyMigration(path){
 const src=(await readFile(new URL("../"+path,import.meta.url),"utf8")).split("\n").filter(x=>!x.trimStart().startsWith("--")&&!/^\s*PRAGMA\s+/i.test(x));
 let buf="";
 for(const line of src){if(!line.trim())continue;buf+=line+"\n";const t=/^CREATE TRIGGER\b/i.test(buf.trim());
  if(t?(/^END;\s*$/.test(line.trim())||(/\bBEGIN\b/.test(line.trim())&&/\bEND;\s*$/.test(line.trim()))):/;\s*$/.test(line.trim())){await db.prepare(buf.trim()).run();buf="";}}
 if(buf.trim())throw new Error("Unterminated SQL in "+path);
}
const sqlOf=async name=>{
 const row=await db.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name=?").bind(name).first();
 assert.ok(row&&row.sql,`trigger ${name} does not exist after the chain`);
 return row.sql.replace(/\s+/g," ");
};

before(async()=>{
 for(const f of (await readdir("migrations")).filter(x=>x.endsWith(".sql")).sort())await applyMigration("migrations/"+f);
});
after(async()=>{await mf.dispose();});

test("trg_deduction_cap_update keeps the period lock, field immutability, lateness reservations and salary cap",async()=>{
 const sql=await sqlOf("trg_deduction_cap_update");
 const required=[
  ["period lock","(SELECT status FROM payroll_periods WHERE id=NEW.payroll_period_id)<>'open'"],
  ["amount immutability","NEW.amount_piasters<>OLD.amount_piasters"],
  ["category immutability","NEW.category<>OLD.category"],
  ["employee immutability","NEW.employee_id<>OLD.employee_id"],
  ["source immutability","NEW.source_id<>OLD.source_id"],
  ["created_by immutability","NEW.created_by_user_id<>OLD.created_by_user_id"],
  ["lateness reservation presence","payroll_lateness_reservations r WHERE r.payroll_period_employee_id=NEW.payroll_period_employee_id AND r.status='ready'"],
  ["lateness reservation not ready","r.status<>'ready'"],
  ["salary cap","pe.base_salary_piasters"],
  ["workflow list","(OLD.status='pending_supervisor' AND NEW.status IN ('pending_ops','approved','rejected','cancelled'))"]
 ];
 for(const [label,fragment] of required)assert.ok(sql.includes(fragment),`trg_deduction_cap_update lost its ${label} block`);
});

test("trg_deduction_cap_insert keeps the cap counter, the period lock and the lateness gate",async()=>{
 const sql=await sqlOf("trg_deduction_cap_insert");
 for(const [label,fragment] of [
  ["period lock","p.status='open'"],
  ["lateness reservation presence","payroll_lateness_reservations"],
  ["cap counter","UPDATE payroll_deduction_cap_usage"],
  ["cap comparison","reserved_amount_piasters+NEW.amount_piasters<=base_salary_piasters"]
 ])assert.ok(sql.includes(fragment),`trg_deduction_cap_insert lost its ${label}`);
});

test("trg_deduction_decision_actor keeps self-approval, identity, role and reason rules",async()=>{
 const sql=await sqlOf("trg_deduction_decision_actor");
 for(const [label,fragment] of [
  ["self approval by employee link","actor_user.employee_id=NEW.employee_id"],
  ["supervisor identity","general_supervisor_identity i WHERE i.supervisor_user_id=NEW.last_actor_user_id AND i.employee_id=NEW.employee_id"],
  ["active actor","u.id=NEW.last_actor_user_id AND u.is_active=1"],
  ["ops role on the ops stage","u.role='ops_manager' AND u.is_active=1"],
  ["rejection reason","length(trim(COALESCE(NEW.decision_reason,'')))<3"],
  ["assignment scope","general_supervisor_assignments gsa"],
  ["final.expenses grant","o.permission_key='final.expenses' AND o.effect='grant'"],
  ["switch open","s.kind='expenses' AND s.enabled=1"]
 ])assert.ok(sql.includes(fragment),`trg_deduction_decision_actor lost its ${label}`);
});

test("trg_deduction_transition_allowlist is still the last-created trigger so it fires first",async()=>{
 const rows=await db.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name='deduction_ledger' ORDER BY rowid").all();
 const names=(rows.results||[]).map(r=>r.name);
 assert.equal(names[names.length-1],"trg_deduction_transition_allowlist",
  "a later trigger would answer a forbidden transition with its own code instead of DEDUCTION_TRANSITION_NOT_ALLOWED");
 const sql=await sqlOf("trg_deduction_transition_allowlist");
 assert.ok(sql.includes("DEDUCTION_TRANSITION_NOT_ALLOWED"));
 assert.ok(sql.includes("(OLD.status='pending_supervisor' AND NEW.status IN ('pending_ops','approved','rejected','cancelled'))"));
});

test("trg_employee_expense_approved_monthly_cap covers both approval stages",async()=>{
 const sql=await sqlOf("trg_employee_expense_approved_monthly_cap");
 assert.ok(sql.includes("WHEN OLD.status IN ('pending_ops','pending_supervisor')"),"the supervisor-stage approval must hit the cap");
 assert.ok(sql.includes("EMPLOYEE_MONTHLY_APPROVED_EXPENSE_CAP_EXCEEDED"));
 assert.ok(sql.includes("created_by_role='employee'"),"only employee-origin expenses count");
});
