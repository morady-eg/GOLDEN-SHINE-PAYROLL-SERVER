import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { after, before, test } from "node:test";
import { Miniflare } from "miniflare";
import { getLatenessSettings, loadLatenessPolicy, saveLatenessSettings } from "../src/lateness-settings.ts";
import { calculateMonthlyLatenessReservation } from "../src/payroll-lateness.ts";

// The lateness switch: two routes, a seeded table, an audit row on every change, and the payroll
// engine reading the bands so "off" really means nothing deducted.

const mf=new Miniflare({workers:[{config:{
 name:"lateness-settings",compatibilityDate:"2026-12-24",
 manifest:{mainModule:"worker.js",modules:{"worker.js":{type:"esm",contents:"export default {};"}}},
 env:{DB:{type:"d1",id:"lateness-settings",name:"lateness-settings"}}
}}]});
const db=await mf.getD1Database("DB"),env={DB:db};
async function applyMigration(path){
 const src=(await readFile(new URL("../"+path,import.meta.url),"utf8")).split("\n").filter(x=>!x.trimStart().startsWith("--")&&!/^\s*PRAGMA\s+/i.test(x));
 let buf="";
 for(const line of src){if(!line.trim())continue;buf+=line+"\n";const trigger=/^CREATE TRIGGER\b/i.test(buf.trim());if(trigger?(/^END;\s*$/.test(line.trim())||(/\bBEGIN\b/.test(line.trim())&&/\bEND;\s*$/.test(line.trim()))):/;\s*$/.test(line.trim())){await db.prepare(buf.trim()).run();buf="";}}
 if(buf.trim())throw new Error("Unterminated SQL in "+path);
}
const at="2026-12-25T18:00:00.000Z";
const opsUser="49000000-0000-4000-8000-000000000901",gsUser="49000000-0000-4000-8000-000000000902";
const opsSession={userId:opsUser,role:"ops_manager",employeeId:null,mustChangePassword:false,tokenVersion:1};
const gsSession={userId:gsUser,role:"general_supervisor",employeeId:null,mustChangePassword:false,tokenVersion:1};
const post=(payload)=>new Request("https://local.test/admin/attendance/lateness",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(payload)});
const result=async r=>({status:r.status,body:await r.json()});

before(async()=>{
 for(const f of (await readdir("migrations")).filter(x=>x.endsWith(".sql")).sort())await applyMigration("migrations/"+f);
 for(const [id,role] of [[opsUser,"ops_manager"],[gsUser,"general_supervisor"]]){
  await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active,token_version,must_change_password,created_at,updated_at) VALUES(?,?,?,?,?,NULL,1,1,0,?,?)").bind(id,"u-"+role,"x","x",role,at,at).run();
 }
});
after(async()=>{await mf.dispose();});

test("the seeded settings are production's: every band off, grace 15",async()=>{
 const read=await result(await getLatenessSettings(env,opsSession));
 assert.equal(read.status,200,JSON.stringify(read.body));
 assert.equal(read.body.enabled,false,"the master switch starts off");
 assert.equal(read.body.grace_minutes,15);
 assert.equal(read.body.bands.length,3);
 assert.ok(read.body.bands.every(band=>band.enabled===false),"every band starts disabled");
 assert.deepEqual(read.body.bands.map(band=>[band.id,band.from_minute,band.to_minute,band.value_kind,band.value]),[["b1",16,30,"fraction_day",25],["b2",31,60,"fraction_day",50],["b3",61,null,"fraction_day",100]]);
 assert.equal(read.body.money_effect,"none");
});

test("with the seeded settings the payroll engine deducts exactly zero for a late month",async()=>{
 const loaded=await loadLatenessPolicy(env);
 assert.ok(loaded.ok,"the policy is readable");
 const policy=loaded.policy;
 assert.ok(policy);
 const month=[{status:"accepted",late_minutes:20,grace_minutes_snapshot:15},{status:"accepted",late_minutes:90,grace_minutes_snapshot:15}];
 const reservation=calculateMonthlyLatenessReservation(500000,month,policy);
 assert.equal(reservation.ready,true);
 assert.equal(reservation.deduction_piasters,0n,"off means off: a 5,000 EGP salary with 35 and 105 minutes late is charged nothing");
});

test("an ops change saves, audits the old and new values, and switches the money on",async()=>{
 const current=await result(await getLatenessSettings(env,opsSession));
 const bands=current.body.bands.map(band=>band.from_minute===16?{...band,enabled:true}:band);
 const saved=await result(await saveLatenessSettings(post({enabled:true,grace_minutes:15,bands,expected_updated_at:current.body.updated_at,reason:"تفعيل شريحة التأخير على النظام القديم"}),env,opsSession));
 assert.equal(saved.status,200,JSON.stringify(saved.body));
 assert.equal(saved.body.money_effect,"banded");
 assert.equal(saved.body.updated_by.user_id,opsUser);
 const audit=await db.prepare("SELECT action,target_id,before_json,after_json,reason,actor_user_id FROM audit_events WHERE action='attendance.lateness_settings.updated'").all();
 assert.equal(audit.results.length,1);
 assert.equal(audit.results[0].target_id,"default");
 assert.equal(audit.results[0].actor_user_id,opsUser);
 assert.match(audit.results[0].reason,/تفعيل/);
 assert.equal(JSON.parse(audit.results[0].before_json).enabled,false);
 assert.equal(JSON.parse(audit.results[0].after_json).enabled,true);
 assert.equal(JSON.parse(audit.results[0].before_json).bands[0].enabled,false);
 assert.equal(JSON.parse(audit.results[0].after_json).bands[0].enabled,true);
 const loaded=await loadLatenessPolicy(env);
 assert.ok(loaded.ok);
 const reservation=calculateMonthlyLatenessReservation(500000,[{status:"accepted",late_minutes:20,grace_minutes_snapshot:15}],loaded.policy);
 assert.equal(reservation.deduction_piasters,4167n,"25% of a day once the band is on");
});

test("a stale expected_updated_at is refused instead of overwriting someone else",async()=>{
 const current=await result(await getLatenessSettings(env,opsSession));
 const stale=await result(await saveLatenessSettings(post({enabled:true,grace_minutes:15,bands:current.body.bands,expected_updated_at:"2026-12-25T00:00:00.000Z",reason:"محاولة قديمة"}),env,opsSession));
 assert.equal(stale.status,409);
 assert.equal(stale.body.error,"CONCURRENT_SETTINGS_UPDATE");
});

test("a gap, a bad grace or a missing reason is refused",async()=>{
 const current=await result(await getLatenessSettings(env,opsSession));
 const gap=[{id:"b1",from_minute:16,to_minute:30,enabled:true,value_kind:"none",value:0},{id:"b2",from_minute:32,to_minute:null,enabled:true,value_kind:"none",value:0}];
 assert.equal((await result(await saveLatenessSettings(post({enabled:true,grace_minutes:15,bands:gap,expected_updated_at:current.body.updated_at,reason:"فجوة"}),env,opsSession))).body.error,"INVALID_BANDS");
 assert.equal((await result(await saveLatenessSettings(post({enabled:true,grace_minutes:300,bands:current.body.bands,expected_updated_at:current.body.updated_at,reason:"سماحية كبيرة"}),env,opsSession))).body.error,"INVALID_GRACE");
 assert.equal((await result(await saveLatenessSettings(post({enabled:true,grace_minutes:15,bands:current.body.bands,expected_updated_at:current.body.updated_at}),env,opsSession))).body.error,"REASON_REQUIRED");
});

test("a supervisor may read the settings but not change them",async()=>{
 const read=await result(await getLatenessSettings(env,gsSession));
 assert.equal(read.status,200);
 const write=await result(await saveLatenessSettings(post({enabled:true,grace_minutes:15,bands:read.body.bands,expected_updated_at:read.body.updated_at,reason:"محاولة مشرف"}),env,gsSession));
 assert.equal(write.status,403);
 assert.equal(write.body.error,"FORBIDDEN");
});

// The grace is money: a negative grace charges minutes that were never late, and a value the reader
// silently replaces would let someone believe a setting took effect when it did not. Four cases, on
// the reader and on the writer.
async function storedGrace(value){
 await db.prepare("UPDATE lateness_settings SET grace_minutes=? WHERE id='default'").bind(value).run();
 return loadLatenessPolicy(env);
}
async function resetGrace(){
 await db.prepare("UPDATE lateness_settings SET grace_minutes=15 WHERE id='default'").run();
}
test("the table itself cannot store a negative, an oversized or a non-numeric grace",async()=>{
 // The column carries CHECK(grace_minutes BETWEEN 0 AND 240), so the dangerous values never land.
 // The reader still validates, because 181..240 passes the CHECK and would otherwise be used.
 for(const bad of [-1,500,"نص"]){
  await assert.rejects(db.prepare("UPDATE lateness_settings SET grace_minutes=? WHERE id='default'").bind(bad).run(),
   /CHECK constraint failed|datatype mismatch/);
 }
 const stored=await db.prepare("SELECT grace_minutes FROM lateness_settings WHERE id='default'").first();
 assert.equal(stored.grace_minutes,15,"the row is unchanged");
});
test("a stored grace of 240 passes the CHECK and is still refused by the reader by name",async()=>{
 const loaded=await storedGrace(240);
 assert.equal(loaded.ok,false);
 assert.equal(loaded.error,"LATENESS_SETTINGS_INVALID");
 assert.equal(loaded.field,"grace_minutes");
 assert.equal(loaded.value,"240");
 await resetGrace();
});
test("a stored grace of 20 is accepted and used",async()=>{
 const loaded=await storedGrace(20);
 assert.equal(loaded.ok,true);
 assert.equal(loaded.policy.grace_minutes,20);
 await resetGrace();
});
test("the writer refuses the same three values and accepts 20",async()=>{
 const current=await result(await getLatenessSettings(env,opsSession));
 const bands=current.body.bands;
 for(const bad of [-1,500,"نص"]){
  const refused=await result(await saveLatenessSettings(post({enabled:false,grace_minutes:bad,bands,expected_updated_at:current.body.updated_at,reason:"اختبار رفض قيمة سماحية غلط"}),env,opsSession));
  assert.ok([400,409].includes(refused.status),JSON.stringify(refused.body));
  assert.equal(refused.body.error,"INVALID_GRACE",JSON.stringify(refused.body));
 }
 const stored=await db.prepare("SELECT grace_minutes FROM lateness_settings WHERE id='default'").first();
 assert.equal(stored.grace_minutes,15,"nothing was written by the refused attempts");
 // The bands must still start one minute after the grace, so a grace of 20 shifts them by five.
 const shifted=[{...bands[0],from_minute:21,to_minute:35},{...bands[1],from_minute:36,to_minute:65},{...bands[2],from_minute:66,to_minute:null}];
 const saved=await result(await saveLatenessSettings(post({enabled:false,grace_minutes:20,bands:shifted,expected_updated_at:current.body.updated_at,reason:"سماحية عشرين دقيقة بعد الاختبار"}),env,opsSession));
 assert.equal(saved.status,200,JSON.stringify(saved.body));
 assert.equal(saved.body.grace_minutes,20);
 await resetGrace();
});
