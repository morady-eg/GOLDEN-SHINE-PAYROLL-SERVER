import type { Env, Session } from "./identity.ts";
import { loadPermissions } from "./authorization.ts";

const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff","referrer-policy":"no-referrer"}});
const idOk=(v:unknown):v is string=>typeof v==="string"&&/^[0-9a-f-]{36}$/i.test(v);
const now=()=>new Date().toISOString();

async function readBody(req:Request):Promise<Record<string,unknown>>{
 const declared=Number(req.headers.get("content-length")||0);
 if(declared>4096||!req.body)throw new Error("BODY");
 const reader=req.body.getReader();const chunks:Uint8Array[]=[];let size=0;
 while(true){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>4096){await reader.cancel();throw new Error("SIZE");}chunks.push(part.value);}
 const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
 const value=JSON.parse(new TextDecoder().decode(bytes));
 if(!value||typeof value!=="object"||Array.isArray(value))throw new Error("JSON");
 return value as Record<string,unknown>;
}

// A weekly rest day is a row with an effective date. Cancelling it stops it counting from its own
// effective date, and the schedule that was in force before it takes over again; restoring puts it
// back exactly as it was. Both are refused once the month it takes effect in has been calculated or
// closed, because the rest day is money.

export type WeeklyRestScheduleRow={id:string;day_of_week:number;effective_from:string};

// The schedule rows that govern [eligibleFrom, lastDay], used by the payroll snapshot so a
// cancelled row is skipped and the previous one takes over.
export async function effectiveWeeklyRestSchedule(env:Env,employeeId:string,eligibleFrom:string,lastDay:string):Promise<WeeklyRestScheduleRow[]>{
 const rows=await env.DB.prepare("SELECT id,day_of_week,effective_from FROM employee_weekly_rest_schedules WHERE employee_id=? AND cancelled_at IS NULL AND effective_from<=? AND (effective_from>=? OR effective_from=(SELECT MAX(s2.effective_from) FROM employee_weekly_rest_schedules s2 WHERE s2.employee_id=? AND s2.cancelled_at IS NULL AND s2.effective_from<?)) ORDER BY effective_from")
  .bind(employeeId,lastDay,eligibleFrom,employeeId,eligibleFrom).all<WeeklyRestScheduleRow>();
 return rows.results||[];
}

async function load(env:Env,scheduleId:string){
 return await env.DB.prepare("SELECT id,employee_id,day_of_week,effective_from,cancelled_at,cancelled_by_user_id FROM employee_weekly_rest_schedules WHERE id=?")
  .bind(scheduleId).first<{id:string;employee_id:string;day_of_week:number;effective_from:string;cancelled_at:string|null;cancelled_by_user_id:string|null}>();
}

export async function cancelWeeklyRestDay(req:Request,env:Env,actor:Session,scheduleId:string){
 if(actor.role!=="ops_manager"||!(await loadPermissions(env,actor)).includes("weekly_rest.manage"))return json({error:"FORBIDDEN"},403);
 let d:Record<string,unknown>;try{d=await readBody(req);}catch{return json({error:"INVALID_BODY"},400);}
 const reason=typeof d.reason==="string"?d.reason.trim():"";
 if(reason.length<3||reason.length>240)return json({error:"REASON_REQUIRED"},400);
 if(!idOk(scheduleId))return json({error:"INVALID_SCHEDULE"},400);
 const row=await load(env,scheduleId);
 if(!row)return json({error:"SCHEDULE_NOT_FOUND"},404);
 if(row.cancelled_at)return json({error:"ALREADY_CANCELLED"},409);
 const at=now();
 try{
  const result=await env.DB.batch([
   env.DB.prepare("UPDATE employee_weekly_rest_schedules SET cancelled_at=?,cancelled_by_user_id=? WHERE id=? AND cancelled_at IS NULL").bind(at,actor.userId,row.id),
   env.DB.prepare("INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,before_json,after_json,request_id) SELECT ?,?,?,?,?,?,?,?,? WHERE changes()>0")
    .bind(crypto.randomUUID(),actor.userId,actor.role,"weekly_rest.day_cancelled","employee_weekly_rest_schedules",row.id,
     JSON.stringify({day_of_week:row.day_of_week,effective_from:row.effective_from,cancelled_at:null}),
     JSON.stringify({cancelled_at:at,cancelled_by_user_id:actor.userId,reason}),crypto.randomUUID()),
  ]);
  if(!result[0].meta||result[0].meta.changes<1)return json({error:"CONCURRENT_CANCELLATION"},409);
 }catch(error){
  const message=String((error as Error).message||"");
  if(message.includes("WEEKLY_REST_CANCELLATION_LOCKED"))return json({error:"MONTH_CALCULATED_OR_CLOSED",effective_from:row.effective_from},409);
  throw error;
 }
 return json({ok:true,schedule:{id:row.id,employee_id:row.employee_id,day_of_week:row.day_of_week,effective_from:row.effective_from,cancelled_at:at}});
}

export async function restoreWeeklyRestDay(req:Request,env:Env,actor:Session,scheduleId:string){
 if(actor.role!=="ops_manager"||!(await loadPermissions(env,actor)).includes("weekly_rest.manage"))return json({error:"FORBIDDEN"},403);
 let d:Record<string,unknown>;try{d=await readBody(req);}catch{return json({error:"INVALID_BODY"},400);}
 const reason=typeof d.reason==="string"?d.reason.trim():"";
 if(reason.length<3||reason.length>240)return json({error:"REASON_REQUIRED"},400);
 if(!idOk(scheduleId))return json({error:"INVALID_SCHEDULE"},400);
 const row=await load(env,scheduleId);
 if(!row)return json({error:"SCHEDULE_NOT_FOUND"},404);
 if(!row.cancelled_at)return json({error:"NOT_CANCELLED"},409);
 const at=now();
 try{
  const result=await env.DB.batch([
   env.DB.prepare("UPDATE employee_weekly_rest_schedules SET cancelled_at=NULL,cancelled_by_user_id=NULL WHERE id=? AND cancelled_at IS NOT NULL").bind(row.id),
   env.DB.prepare("INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,before_json,after_json,request_id) SELECT ?,?,?,?,?,?,?,?,? WHERE changes()>0")
    .bind(crypto.randomUUID(),actor.userId,actor.role,"weekly_rest.day_restored","employee_weekly_rest_schedules",row.id,
     JSON.stringify({cancelled_at:row.cancelled_at,cancelled_by_user_id:row.cancelled_by_user_id}),
     JSON.stringify({cancelled_at:null,reason,restored_effective_from:row.effective_from,day_of_week:row.day_of_week}),crypto.randomUUID()),
  ]);
  if(!result[0].meta||result[0].meta.changes<1)return json({error:"CONCURRENT_RESTORE"},409);
 }catch(error){
  const message=String((error as Error).message||"");
  if(message.includes("WEEKLY_REST_CANCELLATION_LOCKED"))return json({error:"MONTH_CALCULATED_OR_CLOSED",effective_from:row.effective_from},409);
  throw error;
 }
 return json({ok:true,schedule:{id:row.id,employee_id:row.employee_id,day_of_week:row.day_of_week,effective_from:row.effective_from,cancelled_at:null}});
}
