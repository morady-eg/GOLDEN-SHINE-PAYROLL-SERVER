import { AUTO_CHECKOUT_MINUTES } from "./attendance-constants.ts";
import type { Env } from "./identity.ts";
import { notify } from "./notifications.ts";

// The server's scheduled work. Every job is idempotent and safe to run twice: the cron fires on a
// timer, and a retry must never double-write. Each job returns what it changed, and one job
// failing never stops the others.

const now=()=>new Date().toISOString();

export type JobResult={job:string;changed:number;detail?:Record<string,unknown>};

// Spec (attendance-payroll.md, 16 Dec): one punch is enough; the check-out is recorded
// automatically seven hours after the shift start. A day still open after that window gets its
// check-out written here, so a forgotten punch never leaves a day hanging open forever.
export async function autoCheckoutOpenDays(env:Env,nowIso=now()):Promise<JobResult>{
 const cutoff=new Date(new Date(nowIso).getTime()-AUTO_CHECKOUT_MINUTES*60000).toISOString();
 // Only days whose shift started long enough ago that the seven hours have passed.
 const rows=await env.DB.prepare(`SELECT id,work_date,clock_in_at,shift_start_snapshot FROM attendance_days
  WHERE clock_out_at IS NULL AND status='in_progress' AND clock_in_at IS NOT NULL AND clock_in_at<=?
  LIMIT 500`).bind(cutoff).all<{id:string;work_date:string;clock_in_at:string;shift_start_snapshot:string}>();
 let changed=0;
 for(const row of rows.results||[]){
  const checkOut=new Date(new Date(row.clock_in_at).getTime()+AUTO_CHECKOUT_MINUTES*60000).toISOString();
  const result=await env.DB.prepare("UPDATE attendance_days SET clock_out_at=?,updated_at=? WHERE id=? AND clock_out_at IS NULL")
   .bind(checkOut,nowIso,row.id).run();
  if((result.meta?.changes??0)>0)changed+=1;
 }
 return {job:"auto_checkout",changed};
}

// Expired password-reset codes are dead weight and a small liability; the spec gives them two
// minutes, so anything past its expiry and a day old is removed.
export async function prunePasswordResetCodes(env:Env,nowIso=now()):Promise<JobResult>{
 const cutoff=new Date(new Date(nowIso).getTime()-24*60*60*1000).toISOString();
 const result=await env.DB.prepare("DELETE FROM password_reset_codes WHERE expires_at<? OR (consumed_at IS NOT NULL AND consumed_at<?)").bind(cutoff,cutoff).run();
 return {job:"prune_password_reset_codes",changed:result.meta?.changes??0};
}

// Rate-limit windows are short; a day-old row can never matter again.
export async function pruneRateLimits(env:Env,nowIso=now()):Promise<JobResult>{
 const cutoff=new Date(new Date(nowIso).getTime()-24*60*60*1000).toISOString();
 const result=await env.DB.prepare("DELETE FROM auth_rate_limits WHERE updated_at<?").bind(cutoff).run();
 return {job:"prune_rate_limits",changed:result.meta?.changes??0};
}

// Contract-end alerts at 30, 20 and 10 days, to the general manager, the deputy and ops. A
// notification only: nothing about the employee or the money changes. The ledger row is claimed
// before the notification is written, so a re-run cannot send the same warning twice.
export async function contractEndAlerts(env:Env,nowIso=now()):Promise<JobResult>{
 const today=new Intl.DateTimeFormat("en-CA",{timeZone:"Africa/Cairo",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date(nowIso));
 const rows=await env.DB.prepare(`SELECT id,code,name,contract_end_date FROM sites
  WHERE contract_end_date IS NOT NULL AND is_active=1 AND contract_end_date>=? LIMIT 500`).bind(today).all<{id:string;code:string;name:string;contract_end_date:string}>();
 const recipients=await env.DB.prepare("SELECT id FROM users WHERE role IN ('gm','deputy_accounts','ops_manager') AND is_active=1").all<{id:string}>();
 const days=(a:string,b:string)=>Math.round((Date.parse(a+"T00:00:00Z")-Date.parse(b+"T00:00:00Z"))/86400000);
 let changed=0;
 for(const row of rows.results||[]){
  const remaining=days(row.contract_end_date,today);
  if(![30,20,10].includes(remaining))continue;
  for(const user of recipients.results||[]){
   const dedupe=`contract:${row.id}:${row.contract_end_date}:${remaining}:${user.id}`;
   const claimed=await env.DB.prepare("INSERT INTO scheduled_notifications(id,job,dedupe_key,created_at) VALUES(?,?,?,?) ON CONFLICT(job,dedupe_key) DO NOTHING")
    .bind(crypto.randomUUID(),"contract_end_alert",dedupe,nowIso).run();
   if((claimed.meta?.changes??0)<1)continue;
   const id=await notify(env,null,{
    userId:user.id,
    kind:"contract.ending",
    title:`عقد موقع ${row.name} ينتهي بعد ${remaining} يوم`,
    body:`كود الموقع ${row.code} — تاريخ الانتهاء ${row.contract_end_date}`,
    payload:{site_id:row.id,site_code:row.code,site_name:row.name,contract_end_date:row.contract_end_date,days_remaining:remaining},
   });
   await env.DB.prepare("UPDATE scheduled_notifications SET notification_id=? WHERE job=? AND dedupe_key=?").bind(id,"contract_end_alert",dedupe).run();
   changed+=1;
  }
 }
 return {job:"contract_end_alerts",changed};
}

// A reminder to whoever's shift has started and who has not checked in. Once per shift: the
// dedupe key carries the employee and the work date, so the fifteen-minute cron cannot nag.
export async function punchReminders(env:Env,nowIso=now()):Promise<JobResult>{
 const assignments=await env.DB.prepare(`SELECT a.employee_id,u.id AS user_id,e.full_name,s.start_time,COALESCE(st.timezone,'Africa/Cairo') AS timezone
  FROM employee_shift_assignments a
  JOIN employees e ON e.id=a.employee_id
  JOIN users u ON u.employee_id=e.id AND u.is_active=1
  JOIN shifts s ON s.id=a.shift_id
  LEFT JOIN sites st ON st.id=e.site_id
  WHERE e.employment_status='active' LIMIT 1000`).all<{employee_id:string;user_id:string;full_name:string;start_time:string;timezone:string}>();
 let changed=0;
 for(const row of assignments.results||[]){
  let local;
  try{local=localParts(nowIso,row.timezone);}catch{continue;}
  const [hour,minute]=row.start_time.split(":").map(Number);
  if(local.minute<hour*60+minute)continue; // the shift has not started yet
  const checkedIn=await env.DB.prepare("SELECT 1 FROM attendance_days WHERE employee_id=? AND work_date=? LIMIT 1").bind(row.employee_id,local.date).first();
  if(checkedIn)continue;
  const dedupe=`punch:${row.employee_id}:${local.date}`;
  const claimed=await env.DB.prepare("INSERT INTO scheduled_notifications(id,job,dedupe_key,created_at) VALUES(?,?,?,?) ON CONFLICT(job,dedupe_key) DO NOTHING")
   .bind(crypto.randomUUID(),"punch_reminder",dedupe,nowIso).run();
  if((claimed.meta?.changes??0)<1)continue;
  const id=await notify(env,null,{
   userId:row.user_id,
   kind:"attendance.punch_reminder",
   title:"لم تسجّل حضورك اليوم",
   body:`ورديتك بدأت ${row.start_time}`,
   payload:{work_date:local.date},
  });
  await env.DB.prepare("UPDATE scheduled_notifications SET notification_id=? WHERE job=? AND dedupe_key=?").bind(id,"punch_reminder",dedupe).run();
  changed+=1;
 }
 return {job:"punch_reminders",changed};
}

function localParts(iso:string,timeZone:string){
 const parts=new Intl.DateTimeFormat("en-GB",{timeZone,year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).formatToParts(new Date(iso));
 const value=Object.fromEntries(parts.map(part=>[part.type,part.value]));
 return {date:`${value.year}-${value.month}-${value.day}`,minute:Number(value.hour)*60+Number(value.minute)};
}

export async function runScheduled(env:Env,nowIso=now()):Promise<JobResult[]>{
 const jobs=[autoCheckoutOpenDays,prunePasswordResetCodes,pruneRateLimits,contractEndAlerts,punchReminders];
 const results:JobResult[]=[];
 for(const job of jobs){
  try{
   results.push(await job(env,nowIso));
  }catch(error){
   // One failing job must not stop the rest, and the failure is visible in the log.
   console.log(JSON.stringify({event:"scheduled.job_failed",job:job.name,message:String((error as Error).message||error)}));
   results.push({job:job.name,changed:0,detail:{error:"JOB_FAILED"}});
  }
 }
 console.log(JSON.stringify({event:"scheduled.run",at:nowIso,results}));
 return results;
}
