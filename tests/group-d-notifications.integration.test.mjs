import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { after, before, test } from "node:test";
import { Miniflare } from "miniflare";
import { listNotifications, markNotificationRead, markAllNotificationsRead } from "../src/notifications.ts";
import { getDashboard } from "../src/dashboard.ts";

// Group D items 5 and 20: the notification feed and the admin dashboard.

const mf=new Miniflare({workers:[{config:{
 name:"group-d-notifications",compatibilityDate:"2026-12-24",
 manifest:{mainModule:"worker.js",modules:{"worker.js":{type:"esm",contents:"export default {};"}}},
 env:{DB:{type:"d1",id:"group-d-notifications",name:"group-d-notifications"}}
}}]});
const db=await mf.getD1Database("DB"),env={DB:db};
async function applyMigration(path){
 const src=(await readFile(new URL("../"+path,import.meta.url),"utf8")).split("\n").filter(x=>!x.trimStart().startsWith("--")&&!/^\s*PRAGMA\s+/i.test(x));
 let buf="";
 for(const line of src){if(!line.trim())continue;buf+=line+"\n";const t=/^CREATE TRIGGER\b/i.test(buf.trim());if(t?(/^END;\s*$/.test(line.trim())||(/\bBEGIN\b/.test(line.trim())&&/\bEND;\s*$/.test(line.trim()))):/;\s*$/.test(line.trim())){await db.prepare(buf.trim()).run();buf="";}}
 if(buf.trim())throw new Error("Unterminated SQL in "+path);
}
const at="2026-12-24T20:00:00.000Z";
const opsUser="40000000-0000-4000-8000-000000000801",empUser="40000000-0000-4000-8000-000000000802",site="50000000-0000-4000-8000-000000000801",emp="20000000-0000-4000-8000-000000000801";
const ops={userId:opsUser,role:"ops_manager",employeeId:null,mustChangePassword:false,tokenVersion:1};
const employee={userId:empUser,role:"employee",employeeId:emp,mustChangePassword:false,tokenVersion:1};
const result=async r=>({status:r.status,body:await r.json()});

before(async()=>{
 for(const f of (await readdir("migrations")).filter(x=>x.endsWith(".sql")).sort())await applyMigration("migrations/"+f);
 await db.prepare("INSERT INTO sites(id,code,name,is_active) VALUES(?,?,?,1)").bind(site,"SA","Site A").run();
 await db.prepare("INSERT INTO jobs(id,code,title,is_active) VALUES('job','J1','Job',1)").run();
 await db.prepare("INSERT INTO employees(id,employee_code,full_name,employment_status,hired_at,site_id,job_id,created_at,updated_at) VALUES(?,?,?,'active','2026-11-01',?,'job',?,?)").bind(emp,"E1","First",site,at,at).run();
 for(const [id,name,role,employeeId] of [[opsUser,"ops","ops_manager",null],[empUser,"u-e1","employee",emp]]){
  await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active,token_version,must_change_password,created_at,updated_at) VALUES(?,?,?,?,?,?,1,1,0,?,?)").bind(id,name,"x","x",role,employeeId,at,at).run();
 }
 await db.prepare("INSERT INTO notifications(id,user_id,kind,title,body,created_at) VALUES('90000000-0000-4000-8000-000000000001',?, 'attendance','بصمة تحتاج مراجعة','','2026-12-24T19:00:00Z'),('90000000-0000-4000-8000-000000000002',?, 'payroll','تم اعتماد الشهر','','2026-12-24T19:30:00Z')").bind(empUser,empUser).run();
 await db.prepare("INSERT INTO notifications(id,user_id,kind,title,body,created_at) VALUES('90000000-0000-4000-8000-000000000003',?, 'device','جهاز جديد','','2026-12-24T19:45:00Z')").bind(opsUser).run();
});

after(async()=>{await mf.dispose();});

test("a user sees only his own notifications, newest first",async()=>{
 const mine=await result(await listNotifications(new URL("https://local.test/notifications"),env,employee));
 assert.equal(mine.status,200,JSON.stringify(mine.body));
 assert.deepEqual(mine.body.notifications.map(x=>x.id),["90000000-0000-4000-8000-000000000002","90000000-0000-4000-8000-000000000001"]);
 assert.equal(mine.body.unread_count,2);
 const opsFeed=await result(await listNotifications(new URL("https://local.test/notifications"),env,ops));
 assert.deepEqual(opsFeed.body.notifications.map(x=>x.id),["90000000-0000-4000-8000-000000000003"]);
});

test("one notification can be read, then all of them",async()=>{
 const one=await result(await markNotificationRead(new Request("https://local.test/notifications/90000000-0000-4000-8000-000000000001/read",{method:"POST"}),env,employee,"90000000-0000-4000-8000-000000000001"));
 assert.equal(one.status,200,JSON.stringify(one.body));
 const afterOne=await result(await listNotifications(new URL("https://local.test/notifications?unread=1"),env,employee));
 assert.deepEqual(afterOne.body.notifications.map(x=>x.id),["90000000-0000-4000-8000-000000000002"]);
 const notMine=await result(await markNotificationRead(new Request("https://local.test/notifications/90000000-0000-4000-8000-000000000003/read",{method:"POST"}),env,employee,"90000000-0000-4000-8000-000000000003"));
 assert.equal(notMine.status,404);
 const all=await result(await markAllNotificationsRead(env,employee));
 assert.equal(all.status,200,JSON.stringify(all.body));
 assert.equal(all.body.marked,1);
 const none=await result(await listNotifications(new URL("https://local.test/notifications?unread=1"),env,employee));
 assert.deepEqual(none.body.notifications,[]);
});

test("the dashboard returns counts for an admin and refuses an employee",async()=>{
 const dash=await result(await getDashboard(env,ops));
 assert.equal(dash.status,200,JSON.stringify(dash.body));
 assert.equal(dash.body.employees_active,1);
 assert.equal(typeof dash.body.attendance_today.total,"number");
 assert.equal(typeof dash.body.pending.devices,"number");
 const denied=await result(await getDashboard(env,employee));
 assert.equal(denied.status,403);
});
