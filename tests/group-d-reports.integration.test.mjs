import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { after, before, test } from "node:test";
import { Miniflare } from "miniflare";
import { attendanceReport, payrollMonthReport, employeeReport } from "../src/reports.ts";
import { attendanceReportPdf } from "../src/report-pdf.ts";

// Group D item 1, 3 and 4 (the JSON reports). Nothing here recalculates money.

const mf=new Miniflare({workers:[{config:{
 name:"group-d-reports",compatibilityDate:"2026-12-24",
 manifest:{mainModule:"worker.js",modules:{"worker.js":{type:"esm",contents:"export default {};"}}},
 env:{DB:{type:"d1",id:"group-d-reports",name:"group-d-reports"}}
}}]});
const db=await mf.getD1Database("DB"),env={DB:db};
async function applyMigration(path){
 const src=(await readFile(new URL("../"+path,import.meta.url),"utf8")).split("\n").filter(x=>!x.trimStart().startsWith("--")&&!/^\s*PRAGMA\s+/i.test(x));
 let buf="";
 for(const line of src){if(!line.trim())continue;buf+=line+"\n";const t=/^CREATE TRIGGER\b/i.test(buf.trim());if(t?(/^END;\s*$/.test(line.trim())||(/\bBEGIN\b/.test(line.trim())&&/\bEND;\s*$/.test(line.trim()))):/;\s*$/.test(line.trim())){await db.prepare(buf.trim()).run();buf="";}}
 if(buf.trim())throw new Error("Unterminated SQL in "+path);
}
const at="2026-12-24T20:00:00.000Z";
const opsUser="40000000-0000-4000-8000-000000000901",empUser="40000000-0000-4000-8000-000000000902",gsUser="40000000-0000-4000-8000-000000000903";
const site="50000000-0000-4000-8000-000000000901",shift="60000000-0000-4000-8000-000000000901",period="10000000-0000-4000-8000-000000000901";
const empA="20000000-0000-4000-8000-000000000901",empB="20000000-0000-4000-8000-000000000902";
const ops={userId:opsUser,role:"ops_manager",employeeId:null,mustChangePassword:false,tokenVersion:1};
const employee={userId:empUser,role:"employee",employeeId:empA,mustChangePassword:false,tokenVersion:1};
const gs={userId:gsUser,role:"general_supervisor",employeeId:null,mustChangePassword:false,tokenVersion:1};
const result=async r=>({status:r.status,body:await r.json()});

before(async()=>{
 for(const f of (await readdir("migrations")).filter(x=>x.endsWith(".sql")).sort())await applyMigration("migrations/"+f);
 await db.prepare("INSERT INTO sites(id,code,name,is_active) VALUES(?,?,?,1)").bind(site,"SA","Site A").run();
 await db.prepare("INSERT INTO jobs(id,code,title,is_active) VALUES('job','J1','Job',1)").run();
 await db.prepare("INSERT INTO shifts(id,code,name,start_time,end_time,grace_minutes) VALUES(?,?,?,'09:00','17:00',15)").bind(shift,"D","Day").run();
 for(const [id,code] of [[empA,"E1"],[empB,"E2"]]){
  await db.prepare("INSERT INTO employees(id,employee_code,full_name,employment_status,hired_at,site_id,job_id,created_at,updated_at) VALUES(?,?,?,'active','2026-11-01',?,'job',?,?)").bind(id,code,"Name "+code,site,at,at).run();
 }
 await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active,token_version,must_change_password,created_at,updated_at) VALUES(?,?,?,?,'ops_manager',NULL,1,1,0,?,?)").bind(opsUser,"ops","x","x",at,at).run();
 await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active,token_version,must_change_password,created_at,updated_at) VALUES(?,?,?,?,'employee',?,1,1,0,?,?)").bind(empUser,"u-e1","x","x",empA,at,at).run();
 await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active,token_version,must_change_password,created_at,updated_at) VALUES(?,?,?,?,'general_supervisor',NULL,1,1,0,?,?)").bind(gsUser,"gs","x","x",at,at).run();
 for(const [id,employeeId,date,status,late] of [["a1",empA,"2026-12-01","accepted",0],["a2",empA,"2026-12-02","accepted",10],["a3",empB,"2026-12-01","pending_review",0]]){
  await db.prepare("INSERT INTO attendance_days(id,employee_id,work_date,shift_id,shift_start_snapshot,shift_end_snapshot,grace_minutes_snapshot,site_id,late_minutes,status,created_at,updated_at) VALUES(?,?,?,?, '09:00','17:00',15,?,?,?,?,?)").bind(id,employeeId,date,shift,site,late,status,at,at).run();
 }
 await db.prepare("INSERT INTO payroll_periods(id,month_key,status,created_by_user_id,request_id) VALUES(?,?,'open',?,'period-request-0001')").bind(period,"2026-12",opsUser).run();
});

after(async()=>{await mf.dispose();});

test("the attendance report groups by day and by employee",async()=>{
 const report=await result(await attendanceReport(new URL("https://local.test/reports/attendance?from=2026-12-01&to=2026-12-03"),env,ops));
 assert.equal(report.status,200,JSON.stringify(report.body));
 assert.equal(report.body.rows,3);
 const day=report.body.daily.find(x=>x.date==="2026-12-01");
 assert.deepEqual([day.total,day.accepted,day.pending_review],[2,1,1]);
 const byEmp=report.body.employees.find(x=>x.employee_id===empA);
 assert.deepEqual([byEmp.accepted,byEmp.late_minutes],[2,10]);
 const employeeTried=await result(await attendanceReport(new URL("https://local.test/reports/attendance?from=2026-12-01&to=2026-12-03"),env,employee));
 assert.equal(employeeTried.status,403);
 const badRange=await result(await attendanceReport(new URL("https://local.test/reports/attendance?from=2026-12-03&to=2026-12-01"),env,ops));
 assert.equal(badRange.status,400);
});

test("the attendance report also comes back as a PDF built from the same rows",async()=>{
 const response=await attendanceReportPdf(new URL("https://local.test/reports/attendance.pdf?from=2026-12-01&to=2026-12-03"),env,ops);
 assert.equal(response.status,200);
 assert.equal(response.headers.get("content-type"),"application/pdf");
 assert.match(response.headers.get("content-disposition")||"",/attendance-2026-12-01-2026-12-03\.pdf/);
 const bytes=new Uint8Array(await response.arrayBuffer());
 assert.equal(new TextDecoder("latin1").decode(bytes.subarray(0,5)),"%PDF-");
 assert.ok(bytes.length>1000,"the PDF has content");
 const employeeTried=await attendanceReportPdf(new URL("https://local.test/reports/attendance.pdf?from=2026-12-01&to=2026-12-03"),env,employee);
 assert.equal(employeeTried.status,403);
 assert.equal(employeeTried.headers.get("content-type"),"application/json; charset=utf-8");
 const badRange=await attendanceReportPdf(new URL("https://local.test/reports/attendance.pdf?from=2026-12-03&to=2026-12-01"),env,ops);
 assert.equal(badRange.status,400);
});

test("the payroll month report reads stored payroll rows without recalculating",async()=>{
 const report=await result(await payrollMonthReport("2026-12",env,ops));
 assert.equal(report.status,200,JSON.stringify(report.body));
 assert.deepEqual(report.body.employees,[]);
 assert.equal(report.body.employee_count,0);
 assert.equal(report.body.period.month_key,"2026-12");
 const missing=await result(await payrollMonthReport("2026-11",env,ops));
 assert.equal(missing.status,404);
 const denied=await result(await payrollMonthReport("2026-12",env,gs));
 assert.equal(denied.status,403);
});

test("the employee report shows the record and the last 30 days",async()=>{
 const report=await result(await employeeReport(empA,env,ops));
 assert.equal(report.status,200,JSON.stringify(report.body));
 assert.equal(report.body.employee.employee_code,"E1");
 assert.ok(Array.isArray(report.body.attendance));
 const bySelf=await result(await employeeReport(empA,env,employee));
 assert.equal(bySelf.status,200);
 const other=await result(await employeeReport(empB,env,employee));
 assert.equal(other.status,403);
});
