import { MAX_BODY_BYTES } from "./api.ts";
import type { Env, Session } from "./identity.ts";
import { loadPermissions } from "./authorization.ts";

const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff","referrer-policy":"no-referrer"}});
const uuid=()=>crypto.randomUUID();
const now=()=>new Date().toISOString();

async function readBody(req:Request):Promise<Record<string,unknown>>{
 const declared=Number(req.headers.get("content-length")||0);
 if(declared> MAX_BODY_BYTES||!req.body)throw new Error("BODY");
 const reader=req.body.getReader();const chunks:Uint8Array[]=[];let size=0;
 while(true){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size> MAX_BODY_BYTES){await reader.cancel();throw new Error("SIZE");}chunks.push(part.value);}
 const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
 const value=JSON.parse(new TextDecoder().decode(bytes));
 if(!value||typeof value!=="object"||Array.isArray(value))throw new Error("JSON");
 return value as Record<string,unknown>;
}
const text=(v:unknown,max:number)=>typeof v==="string"?v.trim().slice(0,max):"";
const validApp=(v:unknown):v is "employee"|"admin"=>v==="employee"||v==="admin";
const validSha=(v:unknown):v is string=>typeof v==="string"&&/^[0-9a-f]{64}$/i.test(v);
const validDevice=(v:unknown):v is string=>typeof v==="string"&&/^[A-Za-z0-9._:-]{8,128}$/.test(v);
function validApkUrl(value:string){
 try{
  const url=new URL(value);
  return url.protocol==="https:"&&url.hostname==="goldenshine-apk.pages.dev"&&url.pathname.endsWith(".apk")&&!url.search&&!url.hash;
 }catch{return false;}
}

type ReleaseRow={version_code:number;version_name:string;apk_url:string;sha256:string;notes:string;is_required:number;mandatory_at:string|null};

export async function getAppVersion(url:URL,env:Env):Promise<Response>{
 const app=url.searchParams.get("app")||"employee";
 const installedRaw=url.searchParams.get("version_code")||"0";
 const installed=Number(installedRaw);
 if(!validApp(app)||!/^\d{1,10}$/.test(installedRaw)||!Number.isSafeInteger(installed)||installed<0)return json({error:"INVALID_APP_VERSION_QUERY"},400);
 try{
  const latest=await env.DB.prepare("SELECT version_code,version_name,apk_url,sha256,notes,is_required,mandatory_at FROM app_releases WHERE app=? ORDER BY version_code DESC LIMIT 1")
   .bind(app).first<ReleaseRow>();
  if(!latest)return json({update_available:false,update_required:false,reason:"no_release",mandatory_at:null,latest:null});
  const updateAvailable=latest.version_code>installed;
  const updateRequired=updateAvailable&&latest.is_required===1;
  return json({
   update_available:updateAvailable,
   update_required:updateRequired,
   reason:updateRequired?"mandatory_update":updateAvailable?"optional_update":"up_to_date",
   mandatory_at:latest.mandatory_at,
   latest:{
    version_code:latest.version_code,
    version_name:latest.version_name,
    apk_url:latest.apk_url,
    sha256:latest.sha256,
    notes:latest.notes
   }
  });
 }catch(error){
  console.error(JSON.stringify({event:"app_version_lookup_failed",app,error:error instanceof Error?error.message:String(error)}));
  return json({error:"APP_VERSION_UNAVAILABLE"},503);
 }
}

export async function reportAppUpdate(req:Request,env:Env,actor:Session):Promise<Response>{
 if(actor.role!=="employee"||!actor.employeeId)return json({error:"FORBIDDEN"},403);
 let d:Record<string,unknown>;try{d=await readBody(req)}catch{return json({error:"INVALID_REQUEST"},400)}
 const app=d.app,deviceId=d.device_id,versionCode=d.version_code,versionName=text(d.version_name,40);
 if(!validApp(app)||!validDevice(deviceId)||!Number.isSafeInteger(versionCode)||Number(versionCode)<1||versionName.length<1)return json({error:"INVALID_REQUEST"},400);
 const at=now();
 try{
  const result=await env.DB.prepare(`INSERT INTO app_update_reports(app,device_id,user_id,employee_id,version_code,version_name,reported_at)
   VALUES(?,?,?,?,?,?,?)
   ON CONFLICT(app,device_id) DO UPDATE SET user_id=excluded.user_id,employee_id=excluded.employee_id,
    version_code=excluded.version_code,version_name=excluded.version_name,reported_at=excluded.reported_at`)
   .bind(app,deviceId,actor.userId,actor.employeeId,versionCode,versionName,at).run();
  if(result.meta.changes<1)return json({error:"APP_UPDATE_REPORT_FAILED"},409);
  return json({ok:true,reported_at:at});
 }catch(error){
  console.error(JSON.stringify({event:"app_update_report_failed",request_id:req.headers.get("x-request-id"),error:error instanceof Error?error.message:String(error)}));
  return json({error:"APP_UPDATE_REPORT_FAILED"},409);
 }
}

export async function createAppRelease(req:Request,env:Env,actor:Session):Promise<Response>{
 if(actor.role!=="ops_manager"||!(await loadPermissions(env,actor)).includes("employees.manage"))return json({error:"FORBIDDEN"},403);
 let d:Record<string,unknown>;try{d=await readBody(req)}catch{return json({error:"INVALID_REQUEST"},400)}
 const app=d.app,versionCode=d.version_code,versionName=text(d.version_name,40),apkUrl=text(d.apk_url,500),sha256=text(d.sha256,64).toLowerCase(),notes=text(d.notes,2000),required=d.required,mandatoryAt=d.mandatory_at===null||d.mandatory_at===undefined?"":text(d.mandatory_at,40);
 if(!validApp(app)||!Number.isSafeInteger(versionCode)||Number(versionCode)<1||!versionName||!validApkUrl(apkUrl)||!validSha(sha256)||typeof required!=="boolean"||(required&&!mandatoryAt)|| (mandatoryAt&&Number.isNaN(Date.parse(mandatoryAt))))return json({error:"INVALID_RELEASE"},400);
 const id=uuid(),at=now();
 try{
  const result=await env.DB.prepare("INSERT INTO app_releases(id,app,version_code,version_name,apk_url,sha256,notes,is_required,mandatory_at,created_by_user_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
   .bind(id,app,versionCode,versionName,apkUrl,sha256,notes,required?1:0,mandatoryAt||null,actor.userId,at).run();
  if(result.meta.changes<1)return json({error:"APP_RELEASE_CREATE_FAILED"},409);
  return json({ok:true,release:{id,app,version_code:versionCode,version_name:versionName,apk_url:apkUrl,sha256,required,mandatory_at:mandatoryAt||null}},201);
 }catch(error){
  console.error(JSON.stringify({event:"app_release_create_failed",request_id:req.headers.get("x-request-id"),error:error instanceof Error?error.message:String(error)}));
  return json({error:"APP_RELEASE_CONFLICT"},409);
 }
}

export async function listAppReleases(url:URL,env:Env,actor:Session):Promise<Response>{
 if(actor.role!=="ops_manager"||!(await loadPermissions(env,actor)).includes("employees.manage"))return json({error:"FORBIDDEN"},403);
 const app=url.searchParams.get("app")||"";
 if(app&&!validApp(app))return json({error:"INVALID_APP_VERSION_QUERY"},400);
 const rows=await env.DB.prepare("SELECT id,app,version_code,version_name,apk_url,sha256,notes,is_required,mandatory_at,created_at FROM app_releases WHERE (?='' OR app=?) ORDER BY app,version_code DESC LIMIT 100").bind(app,app).all();
 return json({releases:rows.results||[]});
}

export async function updateAppRelease(req:Request,env:Env,actor:Session,releaseId:string):Promise<Response>{
 if(actor.role!=="ops_manager"||!(await loadPermissions(env,actor)).includes("employees.manage"))return json({error:"FORBIDDEN"},403);
 if(!/^[0-9a-f-]{36}$/i.test(releaseId))return json({error:"INVALID_RELEASE"},400);
 let d:Record<string,unknown>;try{d=await readBody(req)}catch{return json({error:"INVALID_REQUEST"},400)}
 const notes=d.notes===undefined?undefined:text(d.notes,2000);
 const required=d.required;
 const mandatoryAt=d.mandatory_at===undefined?undefined:(d.mandatory_at===null?"":text(d.mandatory_at,40));
 if((required!==undefined&&typeof required!=="boolean")||(mandatoryAt!==undefined&&mandatoryAt!==""&&Number.isNaN(Date.parse(mandatoryAt)))||
    (required===undefined&&notes===undefined&&mandatoryAt===undefined))return json({error:"INVALID_RELEASE"},400);
 const current=await env.DB.prepare("SELECT notes,is_required,mandatory_at FROM app_releases WHERE id=?").bind(releaseId).first<{notes:string;is_required:number;mandatory_at:string|null}>();
 if(!current)return json({error:"NOT_FOUND"},404);
 const nextNotes=notes===undefined?current.notes:notes;
 const nextRequired=required===undefined?current.is_required===1:required;
 const nextMandatory=mandatoryAt===undefined?(current.mandatory_at??""):mandatoryAt;
 if(nextRequired&&!nextMandatory)return json({error:"INVALID_RELEASE"},400);
 try{
  const result=await env.DB.prepare("UPDATE app_releases SET notes=?,is_required=?,mandatory_at=? WHERE id=?").bind(nextNotes,nextRequired?1:0,nextMandatory||null,releaseId).run();
  if(result.meta.changes<1)return json({error:"APP_RELEASE_UPDATE_FAILED"},409);
  return json({ok:true,release:{id:releaseId,notes:nextNotes,required:nextRequired,mandatory_at:nextMandatory||null}});
 }catch{return json({error:"APP_RELEASE_UPDATE_FAILED"},409)}
}
