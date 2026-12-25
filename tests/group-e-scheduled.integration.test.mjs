import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { after, before, test } from "node:test";
import { Miniflare } from "miniflare";
import { autoCheckoutOpenDays, prunePasswordResetCodes, pruneRateLimits, runScheduled } from "../src/scheduled.ts";

// The scheduled work. Every job is idempotent: running it twice must change nothing the second
// time, and one failing job must not stop the others.

const mf=new Miniflare({workers:[{config:{
 name:"group-e-scheduled",compatibilityDate:"2026-12-24",
 manifest:{mainModule:"worker.js",modules:{"worker.js":{type:"esm",contents:"export default {};"}}},
 env:{DB:{type:"d1",id:"group-e-scheduled",name:"group-e-scheduled"}}
}}]});
const db=await mf.getD1Database("DB"),env={DB:db};
async function applyMigration(path){
 const src=(await readFile(new URL("../"+path,import.meta.url),"utf8")).split("\n").filter(x=>!x.trimStart().startsWith("--")&&!/^\s*PRAGMA\s+/i.test(x));
 let buf="";
 for(const line of src){if(!line.trim())continue;buf+=line+"\n";const t=/^CREATE TRIGGER\b/i.test(buf.trim());if(t?(/^END;\s*$/.test(line.trim())||(/\bBEGIN\b/.test(line.trim())&&/\bEND;\s*$/.test(line.trim()))):/;\s*$/.test(line.trim())){await db.prepare(buf.trim()).run();buf="";}}
 if(buf.trim())throw new Error("Unterminated SQL in "+path);
}
const at="2026-12-25T20:00:00.000Z";
const opsUser="48000000-0000-4000-8000-000000000901",empUser="48000000-0000-4000-8000-000000000902";
const site="58000000-0000-4000-8000-000000000901",job="58000000-0000-4000-8000-000000000902",shift="68000000-0000-4000-8000-000000000901";
const empA="28000000-0000-4000-8000-000000000901";
const staleDay="38000000-0000-4000-8000-000000000901",freshDay="38000000-0000-4000-8000-000000000902";

before(async()=>{
 for(const f of (await readdir("migrations")).filter(x=>x.endsWith(".sql")).sort())await applyMigration("migrations/"+f);
 await db.prepare("INSERT INTO sites(id,code,name,is_active) VALUES(?,?,?,1)").bind(site,"SA","Site A").run();
 await db.prepare("INSERT INTO jobs(id,code,title,is_active) VALUES(?,?,?,1)").bind(job,"J1","Job").run();
 await db.prepare("INSERT INTO shifts(id,code,name,start_time,end_time,grace_minutes) VALUES(?,?,?,'09:00','17:00',15)").bind(shift,"D","Day").run();
 await db.prepare("INSERT INTO employees(id,employee_code,full_name,employment_status,hired_at,site_id,job_id,created_at,updated_at) VALUES(?,?,?,'active','2026-11-01',?,?,?,?)").bind(empA,"E1","Name E1",site,job,at,at).run();
 for(const [id,username,role,employeeId] of [[opsUser,"ops","ops_manager",null],[empUser,"u-e1","employee",empA]]){
  await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active,token_version,must_change_password,created_at,updated_at) VALUES(?,?,?,?,?,?,1,1,0,?,?)").bind(id,username,"x","x",role,employeeId,at,at).run();
 }
 const day=(id,date,clockIn)=>db.prepare("INSERT INTO attendance_days(id,employee_id,work_date,shift_id,shift_start_snapshot,shift_end_snapshot,grace_minutes_snapshot,site_id,clock_in_at,late_minutes,status,created_at,updated_at) VALUES(?,?,?,?,'09:00','17:00',15,?,?,0,'in_progress',?,?)").bind(id,empA,date,shift,site,clockIn,at,at).run();
 await day(staleDay,"2026-12-24","2026-12-24T06:00:00.000Z");
 await day(freshDay,"2026-12-25","2026-12-25T19:30:00.000Z");
});

after(async()=>{await mf.dispose();});

test("a day left open past the seven hours gets its check-out written",async()=>{
 const result=await autoCheckoutOpenDays(env,at);
 assert.equal(result.changed,1);
 const stale=await db.prepare("SELECT clock_out_at,status FROM attendance_days WHERE id=?").bind(staleDay).first();
 assert.equal(stale.clock_out_at,"2026-12-24T13:00:00.000Z","seven hours after the check-in");
 assert.equal(stale.status,"in_progress","the status is the review flow's business, not the cron's");
 const fresh=await db.prepare("SELECT clock_out_at FROM attendance_days WHERE id=?").bind(freshDay).first();
 assert.equal(fresh.clock_out_at,null,"a day inside its window is left alone");
});

test("running the check-out job again changes nothing",async()=>{
 const again=await autoCheckoutOpenDays(env,at);
 assert.equal(again.changed,0);
 const row=await db.prepare("SELECT clock_out_at FROM attendance_days WHERE id=?").bind(staleDay).first();
 assert.equal(row.clock_out_at,"2026-12-24T13:00:00.000Z","the first check-out stands");
});

test("expired reset codes and stale rate limits are pruned, live ones are kept",async()=>{
 const old="2026-12-20T00:00:00.000Z",recent="2026-12-25T19:59:00.000Z";
 for(const [id,expires] of [["code-old","2026-12-20T00:10:00.000Z"],["code-recent","2026-12-25T23:00:00.000Z"]]){
  await db.prepare("INSERT INTO password_reset_codes(id,user_id,code_hash,expires_at,request_id,created_at) VALUES(?,?,?,?,'reset-request-0001',?)").bind(id,empUser,"hash",expires,old).run();
 }
 const pruned=await prunePasswordResetCodes(env,at);
 assert.equal(pruned.changed,1);
 const left=await db.prepare("SELECT id FROM password_reset_codes").all();
 assert.deepEqual(left.results.map(row=>row.id),["code-recent"]);
 await db.prepare("INSERT INTO auth_rate_limits(rate_key,window_started_at,attempt_count,updated_at) VALUES('old-key',?,3,?)").bind(old,old).run();
 await db.prepare("INSERT INTO auth_rate_limits(rate_key,window_started_at,attempt_count,updated_at) VALUES('live-key',?,3,?)").bind(recent,recent).run();
 const limits=await pruneRateLimits(env,at);
 assert.equal(limits.changed,1);
 const remaining=await db.prepare("SELECT rate_key FROM auth_rate_limits").all();
 assert.deepEqual(remaining.results.map(row=>row.rate_key),["live-key"]);
});

test("the runner reports every job and one failure does not stop the rest",async()=>{
 const results=await runScheduled(env,at);
 assert.equal(results.length,3);
 assert.deepEqual(results.map(row=>row.job),["auto_checkout","prune_password_reset_codes","prune_rate_limits"]);
 assert.ok(results.every(row=>typeof row.changed==="number"));
 const broken={DB:{prepare(){throw new Error("database is gone");}}};
 const survived=await runScheduled(broken,at);
 assert.equal(survived.length,3,"every job is attempted even when one throws");
 assert.ok(survived.every(row=>row.detail?.error==="JOB_FAILED"));
});
