import type { Env } from "./identity.ts";

// The server's scheduled work. Every job is idempotent and safe to run twice: the cron fires on a
// timer, and a retry must never double-write. Each job returns what it changed, and one job
// failing never stops the others.

const now=()=>new Date().toISOString();
const AUTO_CHECKOUT_MINUTES=420;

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

export async function runScheduled(env:Env,nowIso=now()):Promise<JobResult[]>{
 const jobs=[autoCheckoutOpenDays,prunePasswordResetCodes,pruneRateLimits];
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
