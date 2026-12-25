import { loadPermissions } from "./authorization.ts";
import type { Env, Session } from "./identity.ts";

const reply=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff"}});
const idOk=(v:unknown):v is string=>typeof v==="string"&&(/^[0-9a-f]{32}$/i.test(v)||/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v));
const filterOk=(v:string,max=128)=>v.length<=max&&/^[A-Za-z0-9._:@/-]*$/.test(v);
const dateOk=(v:string)=>v===""||(Number.isFinite(Date.parse(v))&&/^\d{4}-\d{2}-\d{2}(?:[ T].*)?$/.test(v));
function parseJson(value:string|null){if(!value)return null;try{return JSON.parse(value);}catch{return null;}}
type AuditRow={id:string;actor_user_id:string|null;actor_role:string;actor_name:string|null;action:string;target_type:string;target_id:string;before_json:string|null;after_json:string|null;reason:string|null;request_id:string;created_at:string};

export async function listAuditEvents(url:URL,env:Env,actor:Session):Promise<Response>{
 if(!(await loadPermissions(env,actor)).includes("audit.read"))return reply({error:"FORBIDDEN"},403);
 const action=url.searchParams.get("action")||"",targetType=url.searchParams.get("target_type")||"",targetId=url.searchParams.get("target_id")||"";
 const from=url.searchParams.get("from")||"",to=url.searchParams.get("to")||"";
 const beforeAt=url.searchParams.get("before_created_at")||"",beforeId=url.searchParams.get("before_id")||"";
 const limit=Number(url.searchParams.get("limit")||50);
 if(!filterOk(action)||!filterOk(targetType)||!filterOk(targetId)||!dateOk(from)||!dateOk(to)||
  (beforeAt!==""&&!dateOk(beforeAt))||(beforeId!==""&&!idOk(beforeId))||
  ((beforeAt==="")!==(beforeId===""))||!Number.isInteger(limit)||limit<1||limit>100)
  return reply({error:"INVALID_FILTER"},400);
 const fromValue=from?(from.length===10?from+" 00:00:00":from.includes("T")?new Date(from).toISOString().slice(0,19).replace("T"," "):from):"";
 const toValue=to?(to.length===10?to+" 23:59:59":to.includes("T")?new Date(to).toISOString().slice(0,19).replace("T"," "):to):"";
 const clauses=["1=1"],binds:(string|number)[]=[];
 if(action){clauses.push("a.action=?");binds.push(action);}
 if(targetType){clauses.push("a.target_type=?");binds.push(targetType);}
 if(targetId){clauses.push("a.target_id=?");binds.push(targetId);}
 if(fromValue){clauses.push("a.created_at>=?");binds.push(fromValue);}
 if(toValue){clauses.push("a.created_at<=?");binds.push(toValue);}
 if(beforeAt){clauses.push("(a.created_at<? OR (a.created_at=? AND a.id<?))");binds.push(beforeAt,beforeAt,beforeId);}
 binds.push(limit);
 const result=await env.DB.prepare(`SELECT a.id,a.actor_user_id,a.actor_role,u.username AS actor_name,a.action,a.target_type,a.target_id,
  a.before_json,a.after_json,a.reason,a.request_id,a.created_at
  FROM audit_events a LEFT JOIN users u ON u.id=a.actor_user_id
  WHERE ${clauses.join(" AND ")} ORDER BY a.created_at DESC,a.id DESC LIMIT ?`).bind(...binds).all<AuditRow>();
 // The trail names who did what. Reading it takes audit.read; seeing the names takes the reserved
// audit.identity.read, so a granted audit.read shows hashed identifiers and nothing more.
 const rows=result.results||[],mask=!(await loadPermissions(env,actor)).includes("audit.identity.read");
 const items=rows.map(row=>({
  id:row.id,actor_role:row.actor_role,
  actor_user_id:mask?null:row.actor_user_id,
  actor_label:row.actor_user_id===null?"النظام":mask?"محجوب":row.actor_name||"غير معروف",
  action:row.action,target_type:row.target_type,target_id:row.target_id,
  before:parseJson(row.before_json),after:parseJson(row.after_json),reason:row.reason,
  request_id:row.request_id,created_at:row.created_at
 }));
 const last=rows.length===limit?rows[rows.length-1]:null;
 return reply({events:items,next_cursor:last?{before_created_at:last.created_at,before_id:last.id}:null});
}
