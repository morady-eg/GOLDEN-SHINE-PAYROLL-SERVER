import { MAX_BODY_BYTES } from "./api.ts";
import type { Env, Session } from "./identity.ts";
import { loadPermissions } from "./authorization.ts";

const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff","referrer-policy":"no-referrer"}});
const uuid=()=>crypto.randomUUID();
const now=()=>new Date().toISOString();
const idOk=(v:unknown):v is string=>typeof v==="string"&&/^[0-9a-f-]{36}$/i.test(v);
async function read(req:Request):Promise<Record<string,unknown>>{
  const declared=Number(req.headers.get("content-length")||0);
  if(declared> MAX_BODY_BYTES)throw new Error("SIZE");
  if(!req.body)throw new Error("BODY");
  const reader=req.body.getReader();const chunks:Uint8Array[]=[];let size=0;
  while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size> MAX_BODY_BYTES){await reader.cancel();throw new Error("SIZE");}chunks.push(value);}
  const bytes=new Uint8Array(size);let offset=0;for(const c of chunks){bytes.set(c,offset);offset+=c.byteLength;}
  const value=JSON.parse(new TextDecoder().decode(bytes));
  if(!value||typeof value!=="object"||Array.isArray(value))throw new Error("BODY");
  return value as Record<string,unknown>;
}
async function allowed(env:Env,session:Session,key:string){return (await loadPermissions(env,session)).includes(key);}
function text(v:unknown,max:number){return typeof v==="string"?v.trim().slice(0,max):"";}
function dateOnly(v:unknown):v is string{return typeof v==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&!Number.isNaN(Date.parse(v+"T00:00:00Z"))&&new Date(v+"T00:00:00Z").toISOString().slice(0,10)===v;}
// A contract runs from its start date for a whole number of months. The end date lands on the same
// day of the month, clamped to the last day when that month is shorter: a contract starting on
// 31 January for one month ends on 28 February, not on 3 March.
export function contractEndDate(start:string,months:number){
 const [year,month,day]=start.split("-").map(Number);
 const target=year*12+(month-1)+months;
 const endYear=Math.floor(target/12),endMonth=(target%12)+1;
 const lastDay=new Date(Date.UTC(endYear,endMonth,0)).getUTCDate();
 return `${String(endYear).padStart(4,"0")}-${String(endMonth).padStart(2,"0")}-${String(Math.min(day,lastDay)).padStart(2,"0")}`;
}
// The site's contract, or nulls when the site has none. All three fields move together.
function contract(d:Record<string,unknown>):{start:string|null;months:number|null;end:string|null}|null{
 const start=d.contract_start_date??null,months=d.contract_duration_months??null;
 if(start===null&&months===null)return {start:null,months:null,end:null};
 if(!dateOnly(start))return null;
 if(typeof months!=="number"||!Number.isInteger(months)||months<1||months>600)return null;
 return {start,months,end:contractEndDate(start,months)};
}

export async function listSites(env:Env,session:Session){
 if(!(await allowed(env,session,"sites.read")))return json({error:"FORBIDDEN"},403);
 if(session.role==="general_supervisor"){
  const r=await env.DB.prepare(`SELECT s.id,s.code,s.name,s.is_active FROM sites s
   WHERE EXISTS(SELECT 1 FROM employees e JOIN general_supervisor_assignments gsa ON gsa.employee_id=e.id
    WHERE e.site_id=s.id AND gsa.supervisor_user_id=? AND gsa.is_active=1)
   ORDER BY s.name LIMIT 500`).bind(session.userId).all();
  return json({sites:r.results||[]});
 }
 const r=await env.DB.prepare("SELECT id,code,name,is_active,contract_start_date,contract_duration_months,contract_end_date FROM sites ORDER BY name LIMIT 500").all();
 return json({sites:r.results||[]});
}
export async function listJobs(env:Env,session:Session){
 if(!(await allowed(env,session,"employees.read")))return json({error:"FORBIDDEN"},403);
 const r=await env.DB.prepare("SELECT id,code,title,is_active FROM jobs ORDER BY title LIMIT 500").all();
 return json({jobs:r.results||[]});
}
export async function saveSite(req:Request,env:Env,actor:Session,update=false){
 if(!(await allowed(env,actor,"sites.manage")))return json({error:"FORBIDDEN"},403);
 let d:Record<string,unknown>;try{d=await read(req)}catch{return json({error:"INVALID_REQUEST"},400)}
 const code=text(d.code,40).toUpperCase(),name=text(d.name,120),active=d.is_active;
 if(!/^[A-Z0-9_-]{2,40}$/.test(code)||name.length<2||name.length>120|| (update&&(!idOk(d.site_id)||typeof active!=="boolean")) || (!update&&active!==undefined))return json({error:"INVALID_REQUEST"},400);
 const terms=contract(d);
 if(!terms)return json({error:"INVALID_CONTRACT"},400);
 const id=update?d.site_id as string:uuid(),at=now();
 const old=update?await env.DB.prepare("SELECT code,name,is_active,contract_start_date,contract_duration_months,contract_end_date,updated_at FROM sites WHERE id=?").bind(id).first<{code:string;name:string;is_active:number;contract_start_date:string|null;contract_duration_months:number|null;contract_end_date:string|null;updated_at:string}>():null;
 if(update&&!old)return json({error:"NOT_FOUND"},404);
 try{
  const statements=update?[
   env.DB.prepare("UPDATE sites SET code=?,name=?,is_active=?,contract_start_date=?,contract_duration_months=?,contract_end_date=?,updated_at=? WHERE id=? AND updated_at=?").bind(code,name,active?1:0,terms.start,terms.months,terms.end,at,id,old!.updated_at),
   env.DB.prepare("INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,before_json,after_json,request_id) SELECT ?,?,?,?,?,?,?,?,? WHERE changes()>0").bind(uuid(),actor.userId,actor.role,"site.updated","site",id,JSON.stringify({code:old!.code,name:old!.name,is_active:old!.is_active,contract_start_date:old!.contract_start_date,contract_duration_months:old!.contract_duration_months,contract_end_date:old!.contract_end_date}),JSON.stringify({code,name,is_active:active,contract_start_date:terms.start,contract_duration_months:terms.months,contract_end_date:terms.end}),uuid())
  ]:[
   env.DB.prepare("INSERT INTO sites(id,code,name,contract_start_date,contract_duration_months,contract_end_date) VALUES(?,?,?,?,?,?)").bind(id,code,name,terms.start,terms.months,terms.end),
   env.DB.prepare("INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,after_json,request_id) SELECT ?,?,?,?,?,?,?,? WHERE changes()>0").bind(uuid(),actor.userId,actor.role,"site.created","site",id,JSON.stringify({code,name,contract_start_date:terms.start,contract_duration_months:terms.months,contract_end_date:terms.end}),uuid())
  ];
  const r=await env.DB.batch(statements);if(!r[0].meta.changes)return json({error:"NOT_FOUND"},404);
  return json({ok:true,site:{id,code,name,is_active:update?active:true,contract_start_date:terms.start,contract_duration_months:terms.months,contract_end_date:terms.end}});
 }catch{return json({error:"SITE_CONFLICT"},409)}
}
export async function saveJob(req:Request,env:Env,actor:Session,update=false){
 if(!(await allowed(env,actor,"employees.manage")))return json({error:"FORBIDDEN"},403);
 let d:Record<string,unknown>;try{d=await read(req)}catch{return json({error:"INVALID_REQUEST"},400)}
 const code=text(d.code,40).toUpperCase(),title=text(d.title,120),active=d.is_active;
 if(!/^[A-Z0-9_-]{2,40}$/.test(code)||title.length<2||title.length>120||(update&&(!idOk(d.job_id)||typeof active!=="boolean"))||(!update&&active!==undefined))return json({error:"INVALID_REQUEST"},400);
 const id=update?d.job_id as string:uuid(),at=now();
 const old=update?await env.DB.prepare("SELECT code,title,is_active,updated_at FROM jobs WHERE id=?").bind(id).first<{code:string;title:string;is_active:number;updated_at:string}>():null;
 if(update&&!old)return json({error:"NOT_FOUND"},404);
 try{
  const statements=update?[
   env.DB.prepare("UPDATE jobs SET code=?,title=?,is_active=?,updated_at=? WHERE id=? AND updated_at=?").bind(code,title,active?1:0,at,id,old!.updated_at),
   env.DB.prepare("INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,before_json,after_json,request_id) SELECT ?,?,?,?,?,?,?,?,? WHERE changes()>0").bind(uuid(),actor.userId,actor.role,"job.updated","job",id,JSON.stringify({code:old!.code,title:old!.title,is_active:old!.is_active}),JSON.stringify({code,title,is_active:active}),uuid())
  ]:[
   env.DB.prepare("INSERT INTO jobs(id,code,title) VALUES(?,?,?)").bind(id,code,title),
   env.DB.prepare("INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,after_json,request_id) SELECT ?,?,?,?,?,?,?,? WHERE changes()>0").bind(uuid(),actor.userId,actor.role,"job.created","job",id,JSON.stringify({code,title}),uuid())
  ];
  const r=await env.DB.batch(statements);if(!r[0].meta.changes)return json({error:"NOT_FOUND"},404);
  return json({ok:true,job:{id,code,title,is_active:update?active:true}});
 }catch{return json({error:"JOB_CONFLICT"},409)}
}
export async function saveEmployee(req:Request,env:Env,actor:Session,update=false){
 if(!(await allowed(env,actor,"employees.manage")))return json({error:"FORBIDDEN"},403);
 let d:Record<string,unknown>;try{d=await read(req)}catch{return json({error:"INVALID_REQUEST"},400)}
 const code=text(d.employee_code,40).toUpperCase(),name=text(d.full_name,160),jobId=d.job_id,siteId=d.site_id;
 const supervisorId=d.supervisor_employee_id===null||d.supervisor_employee_id===""||d.supervisor_employee_id===undefined?null:d.supervisor_employee_id;
 // Login and password reset match on these (new-server.md, Passwords and devices).
 const mobile=d.mobile===undefined?undefined:(d.mobile===null||d.mobile===""?null:String(d.mobile).trim());
 const nationalId=d.national_id===undefined?undefined:(d.national_id===null||d.national_id===""?null:String(d.national_id).trim());
 if((mobile!==undefined&&mobile!==null&&!/^01\d{9}$/.test(mobile))||(nationalId!==undefined&&nationalId!==null&&!/^\d{14}$/.test(nationalId)))return json({error:"INVALID_REQUEST"},400);
 const status=update?d.employment_status:"active";
 if(supervisorId!==null)return json({error:"USE_GENERAL_SUPERVISOR_ASSIGNMENT_ENDPOINT"},400);
 if(!/^[A-Z0-9_-]{2,40}$/.test(code)||name.length<2||name.length>160||!idOk(jobId)||!idOk(siteId)||(supervisorId!==null&&!idOk(supervisorId))||!["active","suspended","terminated"].includes(String(status))||(update&&!idOk(d.employee_id))||(d.hired_at!==undefined&&d.hired_at!==null&&!dateOnly(d.hired_at))||(d.terminated_at!==undefined&&d.terminated_at!==null&&!dateOnly(d.terminated_at)))return json({error:"INVALID_REQUEST"},400);
 const id=update?d.employee_id as string:uuid(),at=now();
 const refs=await env.DB.prepare("SELECT (SELECT is_active FROM jobs WHERE id=?) AS job_active,(SELECT is_active FROM sites WHERE id=?) AS site_active").bind(jobId,siteId).first<{job_active:number|null;site_active:number|null}>();
 if(!refs||refs.job_active!==1||refs.site_active!==1)return json({error:"INACTIVE_OR_MISSING_REFERENCE"},400);
 const old=update?await env.DB.prepare("SELECT employee_code,full_name,job_id,site_id,supervisor_employee_id,employment_status,hired_at,terminated_at,mobile,national_id,updated_at FROM employees WHERE id=?").bind(id).first<{employee_code:string;full_name:string;job_id:string;site_id:string;supervisor_employee_id:string|null;employment_status:string;hired_at:string|null;terminated_at:string|null;mobile:string|null;national_id:string|null;updated_at:string}>():null;
 if(update&&!old)return json({error:"NOT_FOUND"},404);
 const hiredAt=update?(d.hired_at===undefined?old!.hired_at:d.hired_at as string|null):(d.hired_at??null) as string|null;
 const nextMobile=update?(mobile===undefined?old!.mobile:mobile):(mobile??null);
 const nextNationalId=update?(nationalId===undefined?old!.national_id:nationalId):(nationalId??null);
 const terminatedAt=update?(d.terminated_at===undefined?old!.terminated_at:d.terminated_at as string|null):null;
 if((status==="terminated"&&(!terminatedAt||!dateOnly(terminatedAt)))||(status!=="terminated"&&terminatedAt!==null)||(terminatedAt!==null&&hiredAt!==null&&terminatedAt<hiredAt))return json({error:"EMPLOYEE_TERMINATION_DATE_REQUIRED_OR_INVALID"},400);
 if(update&&terminatedAt!==old!.terminated_at){
  const frozen=await env.DB.prepare("SELECT 1 FROM payroll_period_employees WHERE employee_id=? LIMIT 1").bind(id).first();
  if(frozen)return json({error:"EMPLOYEE_TERMINATION_DATE_IMMUTABLE_AFTER_PAYROLL_SNAPSHOT"},409);
 }
 if(update&&hiredAt!==old!.hired_at){
  const history=await env.DB.prepare("SELECT 1 FROM employee_salary_history WHERE employee_id=? UNION ALL SELECT 1 FROM payroll_period_employees WHERE employee_id=? UNION ALL SELECT 1 FROM attendance_days WHERE employee_id=? UNION ALL SELECT 1 FROM weekly_rest_requests WHERE employee_id=? LIMIT 1").bind(id,id,id,id).first();
  if(history)return json({error:"EMPLOYEE_HIRE_DATE_IMMUTABLE"},409);
 }
 if(update&&supervisorId){
  const cycle=await env.DB.prepare("WITH RECURSIVE descendants(id) AS (SELECT id FROM employees WHERE supervisor_employee_id=? UNION ALL SELECT e.id FROM employees e JOIN descendants d ON e.supervisor_employee_id=d.id) SELECT 1 FROM descendants WHERE id=? LIMIT 1").bind(id,supervisorId).first();
  if(cycle)return json({error:"SUPERVISOR_CYCLE"},409);
 }
 try{
  const statements=update?[
   env.DB.prepare("UPDATE employees SET employee_code=?,full_name=?,job_id=?,site_id=?,supervisor_employee_id=?,employment_status=?,hired_at=?,terminated_at=?,mobile=?,national_id=?,updated_at=? WHERE id=? AND updated_at=?").bind(code,name,jobId,siteId,supervisorId,status,hiredAt,terminatedAt,nextMobile,nextNationalId,at,id,old!.updated_at),
   env.DB.prepare("INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,before_json,after_json,request_id) SELECT ?,?,?,?,?,?,?,?,? WHERE changes()>0").bind(uuid(),actor.userId,actor.role,"employee.updated","employee",id,JSON.stringify({employee_code:old!.employee_code,full_name:old!.full_name,job_id:old!.job_id,site_id:old!.site_id,supervisor_employee_id:old!.supervisor_employee_id,employment_status:old!.employment_status,hired_at:old!.hired_at,terminated_at:old!.terminated_at}),JSON.stringify({employee_code:code,full_name:name,job_id:jobId,site_id:siteId,supervisor_employee_id:supervisorId,employment_status:status,hired_at:hiredAt,terminated_at:terminatedAt,mobile:nextMobile,national_id_set:nextNationalId!==null}),uuid())
  ]:[
   env.DB.prepare("INSERT INTO employees(id,employee_code,full_name,job_id,site_id,supervisor_employee_id,employment_status,hired_at,mobile,national_id) VALUES(?,?,?,?,?,?,?,?,?,?)").bind(id,code,name,jobId,siteId,supervisorId,"active",d.hired_at??null,nextMobile,nextNationalId),
   env.DB.prepare("INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,after_json,request_id) SELECT ?,?,?,?,?,?,?,? WHERE changes()>0").bind(uuid(),actor.userId,actor.role,"employee.created","employee",id,JSON.stringify({employee_code:code,full_name:name,job_id:jobId,site_id:siteId,supervisor_employee_id:supervisorId,employment_status:"active",hired_at:d.hired_at??null,mobile:nextMobile,national_id_set:nextNationalId!==null}),uuid())
  ];
  const r=await env.DB.batch(statements);if(!r[0].meta.changes)return json({error:"NOT_FOUND"},404);
  return json({ok:true,employee:{id,employee_code:code,full_name:name,job_id:jobId,site_id:siteId,supervisor_employee_id:supervisorId,employment_status:status,hired_at:hiredAt,terminated_at:terminatedAt,mobile:nextMobile,national_id_set:nextNationalId!==null}});
 }catch{return json({error:"EMPLOYEE_CONFLICT_OR_REFERENCE"},409)}
}

// Employee record read (gaps list item 14) and salary history (item 16). Salary visibility
// follows new-server.md: the employee himself, ops, the GM and the deputy GM.
export async function getEmployee(employeeId:string,env:Env,actor:Session){
 // The employee always sees his own file; everyone else needs employees.read.
 const self=actor.employeeId!==null&&actor.employeeId===employeeId;
 if(!self&&!(await allowed(env,actor,"employees.read")))return json({error:"FORBIDDEN"},403);
 if(!idOk(employeeId))return json({error:"INVALID_EMPLOYEE"},400);
 const row=await env.DB.prepare("SELECT e.id,e.employee_code,e.full_name,e.job_id,j.title AS job_title,e.site_id,s.name AS site_name,e.employment_status,e.hired_at,e.terminated_at,e.mobile,e.supervisor_employee_id FROM employees e LEFT JOIN jobs j ON j.id=e.job_id LEFT JOIN sites s ON s.id=e.site_id WHERE e.id=?").bind(employeeId).first();
 if(!row)return json({error:"EMPLOYEE_NOT_FOUND"},404);
 return json({employee:row});
}
export async function getEmployeeSalaryHistory(employeeId:string,env:Env,actor:Session){
 if(!["ops_manager","gm","deputy_accounts","employee"].includes(actor.role))return json({error:"FORBIDDEN"},403);
 if(!idOk(employeeId))return json({error:"INVALID_EMPLOYEE"},400);
 if(actor.role==="employee"&&actor.employeeId!==employeeId)return json({error:"FORBIDDEN"},403);
 const rows=await env.DB.prepare("SELECT id,effective_from,monthly_salary_piasters,created_at FROM employee_salary_history WHERE employee_id=? ORDER BY effective_from DESC LIMIT 100").bind(employeeId).all();
 return json({employee_id:employeeId,salary_history:rows.results||[]});
}
