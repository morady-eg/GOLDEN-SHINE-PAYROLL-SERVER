import { MAX_BODY_BYTES } from "./api.ts";
import type { Env, Session } from "./identity";
import { loadPermissions } from "./authorization.ts";

const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff","referrer-policy":"no-referrer"}});
const uuid=()=>crypto.randomUUID();
const idOk=(v:unknown):v is string=>typeof v==="string"&&/^[0-9a-f-]{36}$/i.test(v);
async function read(req:Request):Promise<Record<string,unknown>>{
 const len=Number(req.headers.get("content-length")||0);if(len> MAX_BODY_BYTES||!req.body)throw new Error("BODY");
 const reader=req.body.getReader(),chunks:Uint8Array[]=[];let n=0;
 while(true){const x=await reader.read();if(x.done)break;n+=x.value.byteLength;if(n> MAX_BODY_BYTES){await reader.cancel();throw new Error("SIZE");}chunks.push(x.value);}
 const bytes=new Uint8Array(n);let p=0;for(const c of chunks){bytes.set(c,p);p+=c.byteLength;}
 const value=JSON.parse(new TextDecoder().decode(bytes));if(!value||typeof value!=="object"||Array.isArray(value))throw new Error("JSON");return value as Record<string,unknown>;
}
export async function listGeneralSupervisorAssignments(env:Env,actor:Session){
 if(actor.role!=="ops_manager"||!(await loadPermissions(env,actor)).includes("users.read"))return json({error:"FORBIDDEN"},403);
 const rows=await env.DB.prepare(`SELECT a.id,a.supervisor_user_id,s.username AS supervisor_username,a.employee_id,e.employee_code,e.full_name,site.name AS site_name,a.is_active,a.created_at,a.updated_at,
 i.employee_id AS identity_employee_id,identity_employee.employee_code AS identity_employee_code,identity_employee.full_name AS identity_employee_name
 FROM general_supervisor_assignments a JOIN users s ON s.id=a.supervisor_user_id
 JOIN employees e ON e.id=a.employee_id JOIN sites site ON site.id=e.site_id
 LEFT JOIN general_supervisor_identity i ON i.supervisor_user_id=s.id
 LEFT JOIN employees identity_employee ON identity_employee.id=i.employee_id
 ORDER BY s.username,e.employee_code LIMIT 2000`).all();
 return json({assignments:rows.results||[]});
}
export async function mutateGeneralSupervisorAssignment(req:Request,env:Env,actor:Session){
 if(actor.role!=="ops_manager"||!(await loadPermissions(env,actor)).includes("users.manage"))return json({error:"FORBIDDEN"},403);
 let d:Record<string,unknown>;try{d=await read(req)}catch{return json({error:"INVALID_REQUEST"},400)}
 const action=d.action,supervisor=d.supervisor_user_id,employee=d.employee_id;
 if(!["assign","remove","set_identity","preserve_suspended"].includes(String(action))||!idOk(supervisor)||!idOk(employee))return json({error:"INVALID_REQUEST"},400);
 const requestId=uuid(),at=new Date().toISOString();
 if(action==="set_identity"){
  const existing=await env.DB.prepare("SELECT employee_id FROM general_supervisor_identity WHERE supervisor_user_id=?").bind(supervisor).first<{employee_id:string}>();
  if(existing?.employee_id===employee)return json({ok:true,identity_employee_id:employee,request_id:requestId});
  const before=existing?{employee_id:existing.employee_id}:null;
  try{
   const result=await env.DB.batch([
    env.DB.prepare("INSERT INTO general_supervisor_identity(supervisor_user_id,employee_id,assigned_by_user_id,created_at,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(supervisor_user_id) DO UPDATE SET employee_id=excluded.employee_id,assigned_by_user_id=excluded.assigned_by_user_id,updated_at=excluded.updated_at")
     .bind(supervisor,employee,actor.userId,at,at),
    env.DB.prepare("INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,before_json,after_json,request_id) SELECT ?,?,?,?,?,?,?,?,? WHERE changes()>0")
     .bind(uuid(),actor.userId,actor.role,"general_supervisor.identity.set","general_supervisor_identity",supervisor,JSON.stringify(before),JSON.stringify({employee_id:employee}),requestId)
   ]);
   if(!result[0].meta.changes)return json({error:"IDENTITY_MAPPING_FAILED"},409);
   return json({ok:true,identity_employee_id:employee,request_id:requestId},existing?200:201);
  }catch{return json({error:"INVALID_SUPERVISOR_OR_IDENTITY_EMPLOYEE"},409)}
 }
 const current=await env.DB.prepare("SELECT id,is_active FROM general_supervisor_assignments WHERE supervisor_user_id=? AND employee_id=? ORDER BY created_at DESC LIMIT 1").bind(supervisor,employee).first<{id:string;is_active:number}>();
 if(action==="preserve_suspended"){
  const employeeRow=await env.DB.prepare("SELECT employment_status FROM employees WHERE id=?").bind(employee).first<{employment_status:string}>();
  if(employeeRow?.employment_status!=="suspended")return json({error:"EMPLOYEE_NOT_SUSPENDED"},409);
  const identity=await env.DB.prepare("SELECT employee_id FROM general_supervisor_identity WHERE supervisor_user_id=?").bind(supervisor).first<{employee_id:string}>();
  if(!identity)return json({error:"SUPERVISOR_IDENTITY_REQUIRED"},403);
  if(identity.employee_id===employee)return json({error:"SELF_ASSIGNMENT_FORBIDDEN"},403);
  if(current)return json({error:"ASSIGNMENT_ALREADY_RECORDED"},409);
  const id=uuid();
  try{
   const result=await env.DB.batch([
    env.DB.prepare("INSERT INTO general_supervisor_assignments(id,supervisor_user_id,employee_id,assigned_by_user_id,updated_by_user_id,is_active,created_at,updated_at) VALUES(?,?,?,?,?,0,?,?)").bind(id,supervisor,employee,actor.userId,actor.userId,at,at),
    env.DB.prepare("INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,after_json,request_id) SELECT ?,?,?,?,?,?,?,? WHERE changes()>0")
     .bind(uuid(),actor.userId,actor.role,"general_supervisor.assignment.preserved_for_reactivation","general_supervisor_assignment",id,JSON.stringify({supervisor_user_id:supervisor,employee_id:employee,is_active:false}),requestId)
   ]);
   if(!result[0].meta.changes)return json({error:"ASSIGNMENT_PRESERVE_FAILED"},409);
   return json({ok:true,assignment_id:id,is_active:false,restoration_state:"pending_reactivation",request_id:requestId},201);
  }catch{return json({error:"ASSIGNMENT_PRESERVE_CONFLICT"},409)}
 }
 if(action==="assign"){
  if(current?.is_active===1)return json({error:"ASSIGNMENT_ALREADY_ACTIVE"},409);
  if(current?.is_active===0){
   try{
    const result=await env.DB.batch([
     env.DB.prepare("UPDATE general_supervisor_assignments SET is_active=1,updated_by_user_id=?,updated_at=? WHERE id=? AND is_active=0").bind(actor.userId,at,current.id),
     env.DB.prepare("INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,before_json,after_json,request_id) SELECT ?,?,?,?,?,?,?,?,? WHERE changes()>0")
      .bind(uuid(),actor.userId,actor.role,"general_supervisor.assignment.restored","general_supervisor_assignment",current.id,JSON.stringify({is_active:false}),JSON.stringify({is_active:true}),requestId)
    ]);
    if(!result[0].meta.changes)return json({error:"ASSIGNMENT_RESTORE_FAILED"},409);
    return json({ok:true,assignment_id:current.id,is_active:true,restored:true,request_id:requestId},200);
   }catch{return json({error:"EMPLOYEE_MUST_BE_ACTIVE_TO_RESTORE"},409)}
  }
  const id=uuid();
  try{
   const result=await env.DB.batch([
    env.DB.prepare("INSERT INTO general_supervisor_assignments(id,supervisor_user_id,employee_id,assigned_by_user_id,updated_by_user_id,is_active,created_at,updated_at) VALUES(?,?,?,?,?,1,?,?)").bind(id,supervisor,employee,actor.userId,actor.userId,at,at),
    env.DB.prepare("INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,before_json,after_json,request_id) SELECT ?,?,?,?,?,?,?,?,? WHERE changes()>0").bind(uuid(),actor.userId,actor.role,"general_supervisor.assignment.created","general_supervisor_assignment",id,JSON.stringify({is_active:false}),JSON.stringify({supervisor_user_id:supervisor,employee_id:employee,is_active:true}),requestId)
   ]);
   if(!result[0].meta.changes)return json({error:"ASSIGNMENT_FAILED"},409);
   return json({ok:true,assignment_id:id,request_id:requestId},201);
  }catch{return json({error:"INVALID_SUPERVISOR_OR_EMPLOYEE"},409)}
 }
 if(!current||current.is_active!==1)return json({error:"ACTIVE_ASSIGNMENT_NOT_FOUND"},404);
 const result=await env.DB.batch([
  env.DB.prepare("UPDATE general_supervisor_assignments SET is_active=0,updated_by_user_id=?,updated_at=? WHERE id=? AND is_active=1").bind(actor.userId,at,current.id),
  env.DB.prepare("INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,before_json,after_json,request_id) SELECT ?,?,?,?,?,?,?,?,? WHERE changes()>0").bind(uuid(),actor.userId,actor.role,"general_supervisor.assignment.removed","general_supervisor_assignment",current.id,JSON.stringify({supervisor_user_id:supervisor,employee_id:employee,is_active:true}),JSON.stringify({is_active:false}),requestId)
 ]);
 if(!result[0].meta.changes)return json({error:"CONCURRENT_ASSIGNMENT_CHANGE"},409);
 return json({ok:true,assignment_id:current.id,request_id:requestId});
}
