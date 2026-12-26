import { MAX_BODY_BYTES } from "./api.ts";
import type { Env, Session } from "./identity.ts";
import { loadPermissions } from "./authorization.ts";
import type { LatenessBand, LatenessPolicy } from "./payroll-lateness-money.ts";

// The lateness switch. One master `enabled` above three bands; the payroll engine reads them through
// `loadLatenessPolicy`, so "off" means a deduction of exactly zero rather than a constant in code.

// The accepted grace range, one number for the reader, the writer and the attendance screen.
export const GRACE_MAX_MINUTES=180;

const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff","referrer-policy":"no-referrer"}});
const uuid=()=>crypto.randomUUID();
const now=()=>new Date().toISOString();
async function read(req:Request):Promise<Record<string,unknown>>{
 const declared=Number(req.headers.get("content-length")||0);
 if(declared> MAX_BODY_BYTES)throw new Error("SIZE");
 if(!req.body)throw new Error("BODY");
 const reader=req.body.getReader();const chunks:Uint8Array[]=[];let size=0;
 while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size> MAX_BODY_BYTES){await reader.cancel();throw new Error("SIZE");}chunks.push(value);}
 const bytes=new Uint8Array(size);let offset=0;for(const c of chunks){bytes.set(c,offset);offset+=c.byteLength;}
 const parsed=JSON.parse(new TextDecoder().decode(bytes));
 if(!parsed||typeof parsed!=="object"||Array.isArray(parsed))throw new Error("BODY");
 return parsed as Record<string,unknown>;
}
async function allowed(env:Env,actor:Session,key:string){return (await loadPermissions(env,actor)).includes(key);}

type SettingsRow={enabled:number;grace_minutes:number;updated_at:string;updated_by_user_id:string|null;updated_by_role:string|null};
type BandRow={id:string;position:number;from_minute:number;to_minute:number|null;enabled:number;value_kind:LatenessBand["value_kind"];value:number};

/** What the payroll engine uses. Null means the tables could not be read, and the caller keeps the
 * behaviour it had before this table existed rather than silently charging nothing. */
export type LatenessPolicyLoad =
 | {ok:true;policy:LatenessPolicy|null}
 | {ok:false;error:"LATENESS_SETTINGS_INVALID";field:"grace_minutes"|"enabled";value:string};

/** What the payroll engine uses. A missing row means the tables could not be read, and the caller
 * keeps the behaviour it had before this table existed. A row that exists with a value outside the
 * accepted range is refused by name: a silent fallback would let someone believe a wrong setting took
 * effect, and a negative grace charges minutes that were never late. */
export async function loadLatenessPolicy(env:Env):Promise<LatenessPolicyLoad>{
 try{
  const [settings,bands]=await Promise.all([
   env.DB.prepare("SELECT enabled,grace_minutes FROM lateness_settings WHERE id='default'").first<{enabled:number;grace_minutes:number}>(),
   env.DB.prepare("SELECT id,position,from_minute,to_minute,enabled,value_kind,value FROM lateness_bands ORDER BY position").all<BandRow>(),
  ]);
  if(!settings)return {ok:true,policy:null};
  const enabled=Number(settings.enabled),grace=Number(settings.grace_minutes);
  if(!Number.isInteger(enabled)||(enabled!==0&&enabled!==1))
   return {ok:false,error:"LATENESS_SETTINGS_INVALID",field:"enabled",value:String(settings.enabled)};
  if(!Number.isInteger(grace)||grace<0||grace>GRACE_MAX_MINUTES)
   return {ok:false,error:"LATENESS_SETTINGS_INVALID",field:"grace_minutes",value:String(settings.grace_minutes)};
  return {ok:true,policy:{
   enabled:enabled===1,
   grace_minutes:grace,
   bands:(bands.results||[]).map(row=>({
    from_minute:Number(row.from_minute),
    to_minute:row.to_minute===null?null:Number(row.to_minute),
    enabled:Number(row.enabled)===1,
    value_kind:row.value_kind,
    value:Number(row.value),
   })),
  }};
 }catch{return {ok:true,policy:null};}
}

export type PolicyCheck={ok:true;enabled:boolean;grace_minutes:number;bands:LatenessBand[]}|{ok:false;error:string};

/** The document is validated as one thing: bands start after the grace, run in order, never overlap,
 * and the last one is open. The 0..grace range is not a band. */
export function validatePolicy(input:unknown):PolicyCheck{
 if(!input||typeof input!=="object"||Array.isArray(input))return {ok:false,error:"INVALID_BANDS"};
 const body=input as Record<string,unknown>;
 if(typeof body.enabled!=="boolean")return {ok:false,error:"INVALID_ENABLED"};
 const grace=body.grace_minutes;
 if(typeof grace!=="number"||!Number.isInteger(grace)||grace<0||grace>GRACE_MAX_MINUTES)return {ok:false,error:"INVALID_GRACE"};
 const raw=body.bands;
 if(!Array.isArray(raw)||raw.length<1||raw.length>6)return {ok:false,error:"INVALID_BANDS"};
 const bands:LatenessBand[]=[];
 // The bands are measured on the chargeable minutes, which are already net of the grace: the first
 // band starts at the first minute that can be charged.
 let expectedFrom=1;
 for(const item of raw){
  if(!item||typeof item!=="object"||Array.isArray(item))return {ok:false,error:"INVALID_BANDS"};
  const band=item as Record<string,unknown>;
  const from=band.from_minute,to=band.to_minute,enabled=band.enabled,kind=band.value_kind,value=band.value;
  if(typeof enabled!=="boolean")return {ok:false,error:"INVALID_BANDS"};
  if(typeof from!=="number"||!Number.isInteger(from)||from!==expectedFrom)return {ok:false,error:"INVALID_BANDS"};
  if(to!==null&&(typeof to!=="number"||!Number.isInteger(to)||to<from))return {ok:false,error:"INVALID_BANDS"};
  if(typeof kind!=="string"||!["none","fraction_day","minutes","piasters"].includes(kind))return {ok:false,error:"INVALID_VALUE"};
  if(typeof value!=="number"||!Number.isInteger(value)||value<0)return {ok:false,error:"INVALID_VALUE"};
  if(kind==="fraction_day"&&value>100)return {ok:false,error:"INVALID_VALUE"};
  if(kind==="minutes"&&value!==0)return {ok:false,error:"INVALID_VALUE"};
  if(kind==="piasters"&&value>1000000)return {ok:false,error:"INVALID_VALUE"};
  if(kind==="none"&&value!==0)return {ok:false,error:"INVALID_VALUE"};
  bands.push({from_minute:from,to_minute:to as number|null,enabled,value_kind:kind as LatenessBand["value_kind"],value});
  expectedFrom=to===null?from+1:to+1;
 }
 if(bands[bands.length-1].to_minute!==null)return {ok:false,error:"INVALID_BANDS"};
 for(let index=0;index<bands.length-1;index+=1){
  if(bands[index].to_minute===null)return {ok:false,error:"INVALID_BANDS"};
 }
 return {ok:true,enabled:body.enabled,grace_minutes:grace,bands};
}

export function moneyEffect(policy:{enabled:boolean;bands:LatenessBand[]}):"none"|"banded"{
 return policy.enabled&&policy.bands.some(band=>band.enabled&&band.value_kind!=="none")?"banded":"none";
}

export async function getLatenessSettings(env:Env,actor:Session):Promise<Response>{
 if(!(await allowed(env,actor,"attendance.read")))return json({error:"FORBIDDEN"},403);
 const [settings,bands]=await Promise.all([
  env.DB.prepare(`SELECT s.enabled,s.grace_minutes,s.updated_at,s.updated_by_user_id,u.role AS updated_by_role
   FROM lateness_settings s LEFT JOIN users u ON u.id=s.updated_by_user_id WHERE s.id='default'`).first<SettingsRow>(),
  env.DB.prepare("SELECT id,position,from_minute,to_minute,enabled,value_kind,value FROM lateness_bands ORDER BY position").all<BandRow>(),
 ]);
 if(!settings)return json({error:"LATENESS_SETTINGS_MISSING"},500);
 const list=(bands.results||[]).map(row=>({
  id:row.id,from_minute:Number(row.from_minute),to_minute:row.to_minute===null?null:Number(row.to_minute),
  enabled:Number(row.enabled)===1,value_kind:row.value_kind,value:Number(row.value),
 }));
 return json({
  enabled:Number(settings.enabled)===1,
  grace_minutes:Number(settings.grace_minutes),
  bands:list,
  updated_at:settings.updated_at,
  updated_by:settings.updated_by_user_id?{user_id:settings.updated_by_user_id,role:settings.updated_by_role}:null,
  money_effect:moneyEffect({enabled:Number(settings.enabled)===1,bands:list}),
 });
}

export async function saveLatenessSettings(req:Request,env:Env,actor:Session):Promise<Response>{
 // The lateness switch is the deduction itself. It is a reserved key (attendance.rules): only ops
 // can ever hold it, and the reservation — not a role check in the handler — is what keeps it there.
 if(!(await allowed(env,actor,"attendance.rules")))return json({error:"FORBIDDEN"},403);
 let body:Record<string,unknown>;
 try{body=await read(req);}catch{return json({error:"INVALID_BODY"},400);}
 const reason=typeof body.reason==="string"?body.reason.trim():"";
 if(reason.length<1||reason.length>500)return json({error:"REASON_REQUIRED"},400);
 const expected=typeof body.expected_updated_at==="string"?body.expected_updated_at:"";
 if(!expected)return json({error:"INVALID_BODY"},400);
 const checked=validatePolicy(body);
 if(!checked.ok)return json({error:checked.error},400);
 const at=now(),requestId=uuid();
 const current=await env.DB.prepare("SELECT enabled,grace_minutes,updated_at FROM lateness_settings WHERE id='default'").first<SettingsRow>();
 if(!current)return json({error:"LATENESS_SETTINGS_MISSING"},500);
 if(current.updated_at!==expected)return json({error:"CONCURRENT_SETTINGS_UPDATE"},409);
 const beforeBands=await env.DB.prepare("SELECT id,position,from_minute,to_minute,enabled,value_kind,value FROM lateness_bands ORDER BY position").all<BandRow>();
 const before={
  enabled:Number(current.enabled)===1,grace_minutes:Number(current.grace_minutes),
  bands:(beforeBands.results||[]).map(row=>({id:row.id,from_minute:Number(row.from_minute),to_minute:row.to_minute===null?null:Number(row.to_minute),enabled:Number(row.enabled)===1,value_kind:row.value_kind,value:Number(row.value)})),
 };
 const after={enabled:checked.enabled,grace_minutes:checked.grace_minutes,bands:checked.bands};
 try{
  const statements=[
   env.DB.prepare("UPDATE lateness_settings SET enabled=?,grace_minutes=?,updated_by_user_id=?,updated_at=? WHERE id='default' AND updated_at=?").bind(checked.enabled?1:0,checked.grace_minutes,actor.userId,at,expected),
   env.DB.prepare("DELETE FROM lateness_bands").bind(),
   ...checked.bands.map((band,index)=>env.DB.prepare("INSERT INTO lateness_bands(id,position,from_minute,to_minute,enabled,value_kind,value,updated_at) VALUES(?,?,?,?,?,?,?,?)")
    .bind(`b${index+1}`,index+1,band.from_minute,band.to_minute,band.enabled?1:0,band.value_kind,band.value,at)),
   env.DB.prepare("INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,before_json,after_json,reason,request_id) SELECT ?,?,?,?,?,?,?,?,?,? WHERE changes()>0")
    .bind(requestId,actor.userId,actor.role,"attendance.lateness_settings.updated","lateness_settings","default",JSON.stringify(before),JSON.stringify(after),reason,requestId),
  ];
  const results=await env.DB.batch(statements);
  if((results[0].meta?.changes??0)<1)return json({error:"CONCURRENT_SETTINGS_UPDATE"},409);
  return json({ok:true,enabled:checked.enabled,grace_minutes:checked.grace_minutes,bands:checked.bands,updated_at:at,updated_by:{user_id:actor.userId,role:actor.role},money_effect:moneyEffect({enabled:checked.enabled,bands:checked.bands}),audit_event_id:requestId});
 }catch{return json({error:"LATENESS_SETTINGS_WRITE_FAILED"},409);}
}
