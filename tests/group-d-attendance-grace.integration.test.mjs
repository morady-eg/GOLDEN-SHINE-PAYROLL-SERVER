import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { after, before, test } from "node:test";
import { Miniflare } from "miniflare";
import { getAttendanceGrace } from "../src/attendance.ts";

// Group D: GET /admin/attendance/grace. The rule in force is the newest row whose effective_from
// has arrived, per scope. This is a read path over attendance_grace_settings, not a new concept.

const mf=new Miniflare({workers:[{config:{
 name:"group-d-attendance-grace",compatibilityDate:"2026-12-24",
 manifest:{mainModule:"worker.js",modules:{"worker.js":{type:"esm",contents:"export default {};"}}},
 env:{DB:{type:"d1",id:"group-d-attendance-grace",name:"group-d-attendance-grace"}}
}}]});
const db=await mf.getD1Database("DB"),env={DB:db};
async function applyMigration(path){
 const src=(await readFile(new URL("../"+path,import.meta.url),"utf8")).split("\n").filter(x=>!x.trimStart().startsWith("--")&&!/^\s*PRAGMA\s+/i.test(x));
 let buf="";
 for(const line of src){if(!line.trim())continue;buf+=line+"\n";const t=/^CREATE TRIGGER\b/i.test(buf.trim());if(t?(/^END;\s*$/.test(line.trim())||(/\bBEGIN\b/.test(line.trim())&&/\bEND;\s*$/.test(line.trim()))):/;\s*$/.test(line.trim())){await db.prepare(buf.trim()).run();buf="";}}
 if(buf.trim())throw new Error("Unterminated SQL in "+path);
}
const at="2026-12-24T20:00:00.000Z";
const opsUser="42000000-0000-4000-8000-000000000901",empUser="42000000-0000-4000-8000-000000000902",gmUser="42000000-0000-4000-8000-000000000903";
const siteA="52000000-0000-4000-8000-000000000901",siteB="52000000-0000-4000-8000-000000000902",job="52000000-0000-4000-8000-000000000903";
const empA="22000000-0000-4000-8000-000000000901";
const ops={userId:opsUser,role:"ops_manager",employeeId:null,mustChangePassword:false,tokenVersion:1};
const employee={userId:empUser,role:"employee",employeeId:empA,mustChangePassword:false,tokenVersion:1};
const gm={userId:gmUser,role:"gm",employeeId:null,mustChangePassword:false,tokenVersion:1};

before(async()=>{
 for(const f of (await readdir("migrations")).filter(x=>x.endsWith(".sql")).sort())await applyMigration("migrations/"+f);
 await db.prepare("INSERT INTO sites(id,code,name,is_active) VALUES(?,?,?,1)").bind(siteA,"SA","Site A").run();
 await db.prepare("INSERT INTO sites(id,code,name,is_active) VALUES(?,?,?,1)").bind(siteB,"SB","Site B").run();
 await db.prepare("INSERT INTO jobs(id,code,title,is_active) VALUES(?,?,?,1)").bind(job,"J1","Job").run();
 await db.prepare("INSERT INTO employees(id,employee_code,full_name,employment_status,hired_at,site_id,job_id,created_at,updated_at) VALUES(?,?,?,'active','2026-11-01',?,?,?,?)").bind(empA,"E1","Name E1",siteA,job,at,at).run();
 for(const [id,username,role,employeeId] of [[opsUser,"ops","ops_manager",null],[empUser,"u-e1","employee",empA],[gmUser,"gm","gm",null]]){
  await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active,token_version,must_change_password,created_at,updated_at) VALUES(?,?,?,?,?,?,1,1,0,?,?)").bind(id,username,"x","x",role,employeeId,at,at).run();
 }
 const grace=(id,scope,siteId,minutes,from,request)=>db.prepare("INSERT INTO attendance_grace_settings(id,scope,site_id,grace_minutes,effective_from,created_by_user_id,request_id,created_at) VALUES(?,?,?,?,?,?,?,?)").bind(id,scope,siteId,minutes,from,opsUser,request,at).run();
 await grace("g1","all",null,15,"2026-11-01","grace-request-0001");
 await grace("g2","all",null,20,"2027-01-01","grace-request-0002");
 await grace("g3","site",siteA,30,"2026-11-15","grace-request-0003");
 await grace("g4","site",siteA,45,"2027-02-01","grace-request-0004");
 await grace("g5","site",siteB,10,"2026-12-01","grace-request-0005");
});

after(async()=>{await mf.dispose();});

test("the effective rule is the newest one whose date has arrived, per scope",async()=>{
 const response=await getAttendanceGrace(new URL("https://local.test/admin/attendance/grace?as_of=2026-12-24"),env,ops);
 assert.equal(response.status,200);
 const body=await response.json();
 assert.equal(body.as_of,"2026-12-24");
 assert.equal(body.global.grace_minutes,15);
 assert.equal(body.global.id,"g1");
 const siteARule=body.sites.find(x=>x.site_id===siteA);
 const siteBRule=body.sites.find(x=>x.site_id===siteB);
 assert.equal(siteARule.grace_minutes,30);
 assert.equal(siteARule.site_name,"Site A");
 assert.equal(siteBRule.grace_minutes,10);
 // A rule dated in the future is in the history but is not the one in force.
 assert.ok(body.settings.some(x=>x.id==="g2"));
 assert.ok(!body.sites.some(x=>x.id==="g4"));
});

test("a later date picks up the newer rule",async()=>{
 const body=await (await getAttendanceGrace(new URL("https://local.test/admin/attendance/grace?as_of=2027-02-05"),env,ops)).json();
 assert.equal(body.global.grace_minutes,20);
 assert.equal(body.sites.find(x=>x.site_id===siteA).grace_minutes,45);
});

test("a date before any rule leaves the global rule empty",async()=>{
 const body=await (await getAttendanceGrace(new URL("https://local.test/admin/attendance/grace?as_of=2026-10-01"),env,ops)).json();
 assert.equal(body.global,null);
 assert.equal(body.sites.length,0);
});

test("a bad date is refused and an employee cannot read the rules",async()=>{
 const bad=await getAttendanceGrace(new URL("https://local.test/admin/attendance/grace?as_of=24-12-2026"),env,ops);
 assert.equal(bad.status,400);
 const employeeTried=await getAttendanceGrace(new URL("https://local.test/admin/attendance/grace"),env,employee);
 assert.equal(employeeTried.status,403);
 // The old server gave the general manager attendance_rules_read, so the gm reads the rules; the
 // employee, who has no such key, is still refused above.
 const gmReads=await getAttendanceGrace(new URL("https://local.test/admin/attendance/grace"),env,gm);
 assert.equal(gmReads.status,200,"the gm reads attendance rules, as the old server allowed");
});
