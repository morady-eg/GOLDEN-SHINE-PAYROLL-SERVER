import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { after, before, test } from "node:test";
import { Miniflare } from "miniflare";
import { decideWeeklyRest, listWeeklyRest, requestWeeklyRest } from "../src/weekly-rest.ts";

// Two things the employee screen must not work out for itself: which day is his fixed rest day and
// how much of the month's rest he has used, and which calendar date "rest on Tuesday of that week"
// actually is. The server answers both from the sources the payroll engine reads.

const mf=new Miniflare({workers:[{config:{
 name:"weekly-rest-app",compatibilityDate:"2026-12-24",
 manifest:{mainModule:"worker.js",modules:{"worker.js":{type:"esm",contents:"export default {};"}}},
 env:{DB:{type:"d1",id:"weekly-rest-app",name:"weekly-rest-app"}}
}}]});
const db=await mf.getD1Database("DB"),env={DB:db};
async function applyMigration(path){
 const src=(await readFile(new URL("../"+path,import.meta.url),"utf8")).split("\n").filter(x=>!x.trimStart().startsWith("--")&&!/^\s*PRAGMA\s+/i.test(x));
 let buf="";
 for(const line of src){if(!line.trim())continue;buf+=line+"\n";const t=/^CREATE TRIGGER\b/i.test(buf.trim());
  if(t?(/^END;\s*$/.test(line.trim())||(/\bBEGIN\b/.test(line.trim())&&/\bEND;\s*$/.test(line.trim()))):/;\s*$/.test(line.trim())){await db.prepare(buf.trim()).run();buf="";}}
 if(buf.trim())throw new Error("Unterminated SQL in "+path);
}
const at="2026-12-25T07:00:00.000Z";
const id=n=>`8d000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
const site=id(1),job=id(2),emp=id(3),empUser=id(4),ops=id(5),period=id(6),pe=id(7),salary=id(8),emp2=id(9),emp2User=id(11);
const empSession={userId:empUser,role:"employee",employeeId:emp,mustChangePassword:false,tokenVersion:1,deviceId:null};
const emp2Session={userId:emp2User,role:"employee",employeeId:emp2,mustChangePassword:false,tokenVersion:1,deviceId:null};
const post=(path,body)=>new Request("https://local.test"+path,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
const get=path=>new Request("https://local.test"+path);

const cairoToday=()=>new Date().toLocaleDateString("en-CA",{timeZone:"Africa/Cairo"});
const addDays=(d,n)=>{const x=new Date(d+"T12:00:00Z");x.setUTCDate(x.getUTCDate()+n);return x.toISOString().slice(0,10);};
const weekdayOf=d=>new Date(d+"T12:00:00Z").getUTCDay();
const mondayOf=d=>addDays(d,-((weekdayOf(d)+6)%7));
const monthEndOf=month=>new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5,7)),0)).toISOString().slice(0,10);
const shiftMonth=(month,n)=>{let y=Number(month.slice(0,4)),m=Number(month.slice(5,7))+n;while(m>12){m-=12;y+=1;}while(m<1){m+=12;y-=1;}return `${y}-${String(m).padStart(2,"0")}`;};
const firstWeekdayIn=(month,day)=>{for(let d=1;d<=7;d+=1){const date=`${month}-0${d}`;if(weekdayOf(date)===day)return date;}throw new Error("unreachable");};
const countRequests=async()=>(await db.prepare("SELECT COUNT(*) AS n FROM weekly_rest_requests").first()).n;

const thisMonth=cairoToday().slice(0,7);
const nextMonth=shiftMonth(thisMonth,1);
const nextMonday=firstWeekdayIn(nextMonth,1);
const afterNextMonth=shiftMonth(nextMonth,1);
const afterNextMonday=firstWeekdayIn(afterNextMonth,1);
const opsSession={userId:ops,role:"ops_manager",employeeId:null,mustChangePassword:false,tokenVersion:1,deviceId:null};

before(async()=>{
 for(const f of (await readdir("migrations")).filter(x=>x.endsWith(".sql")).sort())await applyMigration("migrations/"+f);
 await db.prepare("INSERT INTO sites(id,code,name) VALUES(?,?,?)").bind(site,"S1","Site").run();
 await db.prepare("INSERT INTO jobs(id,code,title) VALUES(?,?,?)").bind(job,"J1","Technician").run();
 await db.prepare("INSERT INTO employees(id,employee_code,full_name,job_id,site_id,employment_status,hired_at) VALUES(?,?,?,?,?,'active','2026-01-01')").bind(emp,"E-1","Employee One",job,site).run();
 await db.prepare("INSERT INTO employees(id,employee_code,full_name,job_id,site_id,employment_status,hired_at) VALUES(?,?,?,?,?,'active','2026-01-01')").bind(emp2,"E-2","Employee Two",job,site).run();
 for(const [u,role,employeeId] of [[empUser,"employee",emp],[emp2User,"employee",emp2],[ops,"ops_manager",null]])
  await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active,token_version,must_change_password,created_at,updated_at) VALUES(?,?,?,?,?,?,1,1,0,?,?)").bind(u,"u-"+u.slice(-6),"x","x",role,employeeId,at,at).run();
 // Fixed rest day: Friday.
 await db.prepare("INSERT INTO employee_weekly_rest_schedules(id,employee_id,day_of_week,effective_from,created_by_user_id,request_id) VALUES(?,?,?,?,?,?)").bind(id(10),emp,5,"2026-01-01",ops,"rest-schedule-0001").run();
 // A closed-month snapshot freezes the same schedule for next month, which is the engine's own source.
 await db.prepare("INSERT INTO employee_salary_history(id,employee_id,effective_from,monthly_salary_piasters,created_by_user_id,request_id) VALUES(?,?,?,?,?,?)").bind(salary,emp,"2026-01-01",300000,ops,"salary-history-0001").run();
 await db.prepare("INSERT INTO payroll_periods(id,month_key,status,created_by_user_id,request_id) VALUES(?,?,'open',?,?)").bind(period,nextMonth,ops,"period-create-0001").run();
 await db.prepare("INSERT INTO payroll_period_employees(id,payroll_period_id,employee_id,base_salary_piasters,created_by_user_id,request_id,salary_source_version,salary_snapshot_json) VALUES(?,?,?,?,?,?,?,?)")
  .bind(pe,period,emp,300000,ops,"snapshot-request-0001",salary,JSON.stringify({month_key:nextMonth,salary_history_id:salary,monthly_salary_piasters:300000,weekly_rest_schedule:[{effective_from:"2026-01-01",day_of_week:5}],calculation_version:"salary-snapshot-v1",proration:"none"})).run();
});

after(async()=>{await mf.dispose();});

test("/leave/mine reports the fixed rest day and the month's rest budget from the live schedule",async()=>{
 const res=await listWeeklyRest(new URL("https://local.test/leave/mine?month="+thisMonth),env,empSession);
 assert.equal(res.status,200);
 const body=await res.json();
 assert.equal(body.month,thisMonth);
 assert.deepEqual(body.fixed_day,{weekday:5,name:"friday",source:"rest_schedule"});
 assert.equal(body.month_limit,4);
 assert.equal(body.month_used,0);
 assert.deepEqual(body.requests,[]);
});

test("/leave/mine takes the fixed day from the frozen salary snapshot when the month has one",async()=>{
 const res=await listWeeklyRest(new URL("https://local.test/leave/mine?month="+nextMonth),env,empSession);
 assert.equal(res.status,200);
 const body=await res.json();
 assert.deepEqual(body.fixed_day,{weekday:5,name:"friday",source:"salary_snapshot"});
});

test("/leave/mine counts approved alternate days, and a fixed-day request spends no alternate",async()=>{
 // Approvals go through the decision route, not a direct insert: the trigger refuses a row that
 // arrives already approved, which is what keeps every paid rest day behind a decision.
 const rows=[[20,addDays(nextMonday,1),addDays(nextMonday,2)],
  [21,addDays(nextMonday,8),addDays(nextMonday,9)],
  [22,addDays(nextMonday,14),addDays(nextMonday,18)],
  [23,addDays(nextMonday,22),addDays(nextMonday,23)]];
 for(const [n,weekStart,restDate] of rows)
  await db.prepare("INSERT INTO weekly_rest_requests(id,employee_id,rest_date,week_start,requested_by_user_id,requested_by_role,status,created_at,updated_at) VALUES(?,?,?,?,?,'employee','pending_ops',?,?)")
   .bind(id(n),emp,restDate,weekStart,empUser,at,at).run();
 for(const n of [20,21,22]){
  const res=await decideWeeklyRest(post("/leave/weekly-rest/review",{request_id:id(n),decision:"approve"}),env,opsSession);
  assert.equal(res.status,200);
 }
 const reject=await decideWeeklyRest(post("/leave/weekly-rest/review",{request_id:id(23),decision:"reject",reason:"coverage"}),env,opsSession);
 assert.equal(reject.status,200);
 const body=await (await listWeeklyRest(new URL("https://local.test/leave/mine?month="+nextMonth),env,empSession)).json();
 assert.equal(body.month_used,2);
 assert.equal(body.requests.filter(x=>x.status==="approved").length,3);
 assert.equal(body.requests.filter(x=>x.status==="rejected").length,1);
});

test("the month limit is the rule of four, not the calendar",async()=>{
 // A month can hold five Fridays; the owner's rule is still four paid rest days a month.
 let month=thisMonth,fiveFridayMonth=null;
 for(let i=0;i<24;i+=1){
  const end=monthEndOf(month);
  let count=0;
  for(let d=1;d<=Number(end.slice(8,10));d+=1)if(weekdayOf(`${month}-${String(d).padStart(2,"0")}`)===5)count+=1;
  if(count===5){fiveFridayMonth=month;break;}
  month=shiftMonth(month,1);
 }
 assert.ok(fiveFridayMonth,"a month with five Fridays");
 const body=await (await listWeeklyRest(new URL("https://local.test/leave/mine?month="+fiveFridayMonth),env,empSession)).json();
 assert.equal(body.fixed_day.weekday,5);
 assert.equal(body.month_limit,4);
});

test("an employee with no rest day on record gets no invented day and no budget",async()=>{
 const body=await (await listWeeklyRest(new URL("https://local.test/leave/mine?month="+thisMonth),env,emp2Session)).json();
 assert.equal(body.fixed_day,null);
 assert.equal(body.month_limit,null);
 assert.equal(body.month_used,0);
});

test("weekday alone books the nearest upcoming that weekday, never the current week",async()=>{
 const today=cairoToday(),todayWeekday=weekdayOf(today);
 // A weekday that is not today: the next time it comes round.
 const other=(todayWeekday+2)%7;
 const res=await requestWeeklyRest(post("/leave/weekly-rest",{weekday:other}),env,emp2Session);
 assert.equal(res.status,200);
 const body=await res.json();
 const expected=addDays(today,(other-todayWeekday+7)%7);
 assert.equal(body.rest_date,expected,"the nearest upcoming weekday, not the one that already passed");
 assert.ok(body.rest_date>=today);
 assert.equal(body.week_start,mondayOf(body.rest_date));
});

test("weekday alone with today's own weekday books today",async()=>{
 const today=cairoToday();
 const res=await requestWeeklyRest(post("/leave/weekly-rest",{weekday:weekdayOf(today)}),env,emp2Session);
 assert.equal(res.status,200);
 const body=await res.json();
 assert.equal(body.rest_date,today,"today is upcoming, so it is allowed");
 assert.equal(body.week_start,mondayOf(today));
});

test("an explicit week_start in the past is still refused, even with a weekday",async()=>{
 const before=await countRequests();
 // A past week whose Monday and Wednesday sit in the same month, so the refusal under test is the
 // past date and not the month rule.
 const today=cairoToday();
 let pastMonday=null;
 for(let k=1;k<=8;k+=1){
  const candidate=mondayOf(addDays(today,-7*k));
  if(addDays(candidate,3).slice(0,7)===candidate.slice(0,7)&&addDays(candidate,3)<today){pastMonday=candidate;break;}
 }
 assert.ok(pastMonday,"a past week inside one month");
 const res=await requestWeeklyRest(post("/leave/weekly-rest",{week_start:pastMonday,weekday:3}),env,emp2Session);
 assert.equal(res.status,409);
 assert.equal((await res.json()).error,"REST_DATE_PASSED");
 assert.equal(await countRequests(),before);
});

test("an unknown month is refused instead of guessed",async()=>{
 const res=await listWeeklyRest(new URL("https://local.test/leave/mine?month=2026-13"),env,empSession);
 assert.equal(res.status,400);
 assert.equal((await res.json()).error,"INVALID_MONTH");
});

test("POST /leave/weekly-rest turns week_start + weekday into the rest date",async()=>{
 const res=await requestWeeklyRest(post("/leave/weekly-rest",{week_start:afterNextMonday,weekday:2}),env,empSession);
 assert.equal(res.status,200);
 const body=await res.json();
 assert.equal(body.rest_date,addDays(afterNextMonday,2));
 assert.equal(body.week_start,afterNextMonday);
 assert.equal(body.status,"pending_ops");
});

test("the weekday may be sent as a name as well as a number",async()=>{
 const res=await requestWeeklyRest(post("/leave/weekly-rest",{week_start:addDays(afterNextMonday,7),weekday:"tuesday"}),env,empSession);
 assert.equal(res.status,200);
 assert.equal((await res.json()).rest_date,addDays(afterNextMonday,9));
});

test("a week start that is not a Monday is refused by name",async()=>{
 const before=await countRequests();
 const res=await requestWeeklyRest(post("/leave/weekly-rest",{week_start:addDays(afterNextMonday,1),weekday:2}),env,empSession);
 assert.equal(res.status,400);
 assert.equal((await res.json()).error,"WEEK_START_NOT_MONDAY");
 assert.equal(await countRequests(),before);
});

test("an out-of-range weekday is refused instead of clamped",async()=>{
 const before=await countRequests();
 for(const weekday of [7,-1,"funday",null]){
  const res=await requestWeeklyRest(post("/leave/weekly-rest",{week_start:afterNextMonday,weekday}),env,empSession);
  assert.equal(res.status,400);
  assert.equal((await res.json()).error,"INVALID_WEEKDAY");
 }
 assert.equal(await countRequests(),before);
});

test("a weekday that lands in a past week is refused, not moved forward",async()=>{
 const before=await countRequests();
 const pastMonday=mondayOf(addDays(cairoToday(),-14));
 const res=await requestWeeklyRest(post("/leave/weekly-rest",{week_start:pastMonday,weekday:2}),env,empSession);
 assert.equal(res.status,409);
 const body=await res.json();
 assert.equal(body.error,"REST_DATE_PASSED");
 assert.equal(body.rest_date,addDays(pastMonday,2));
 assert.equal(await countRequests(),before);
});

test("a weekday that lands outside the week start's month is refused by name",async()=>{
 let month=nextMonth,weekStart=null;
 for(let i=0;i<12;i+=1){
  const lastMonday=mondayOf(monthEndOf(month));
  if(addDays(lastMonday,6).slice(0,7)!==month){weekStart=lastMonday;break;}
  month=shiftMonth(month,1);
 }
 assert.ok(weekStart,"a month with a week that crosses its end");
 const before=await countRequests();
 const res=await requestWeeklyRest(post("/leave/weekly-rest",{week_start:weekStart,weekday:6}),env,empSession);
 assert.equal(res.status,400);
 const body=await res.json();
 assert.equal(body.error,"REST_DATE_OUTSIDE_MONTH");
 assert.equal(body.rest_date,addDays(weekStart,6));
 assert.equal(await countRequests(),before);
});

test("the explicit rest_date path still works and still refuses a past date",async()=>{
 const ok=await requestWeeklyRest(post("/leave/weekly-rest",{rest_date:addDays(afterNextMonday,17)}),env,empSession);
 assert.equal(ok.status,200);
 const okBody=await ok.json();
 assert.equal(okBody.rest_date,addDays(afterNextMonday,17));
 assert.equal(okBody.week_start,addDays(afterNextMonday,14));
 const past=await requestWeeklyRest(post("/leave/weekly-rest",{rest_date:addDays(cairoToday(),-1)}),env,empSession);
 assert.equal(past.status,409);
 assert.equal((await past.json()).error,"REST_DATE_PASSED");
});
