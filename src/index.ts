import { login, logout, requireSession, changePassword, listDevices, decideDevice, type Env } from "./identity";\nimport { loadPermissions, PERMISSIONS } from "./authorization";\nimport { listUsers, createUser, updateUser } from "./users";
const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff","referrer-policy":"no-referrer"}});
export default {async fetch(request:Request,env:Env):Promise<Response>{
 const url=new URL(request.url);
 try{
  if(request.method==="GET"&&url.pathname==="/health")return json({ok:true,service:"golden-shine-payroll"});
  if(request.method==="POST"&&url.pathname==="/auth/login")return await login(request,env);
  if(request.method==="POST"&&url.pathname==="/auth/logout")return await logout(request,env);
  const session=await requireSession(request,env);
  if(url.pathname==="/auth/me"&&request.method==="GET"){
   if(!session)return json({error:"UNAUTHORIZED"},401);
   return json({user:{id:session.userId,role:session.role,employee_id:session.employeeId,must_change_password:session.mustChangePassword}});
  }
  if(!session)return json({error:"UNAUTHORIZED"},401);
  if(request.method==="POST"&&url.pathname==="/auth/change-password")return await changePassword(request,env,session);
  // Forced password change blocks all administrative routes until completed.
  if(request.method==="GET"&&url.pathname==="/auth/permissions")return json({permissions:await loadPermissions(env,session)});\n  if(session.mustChangePassword)return json({error:"PASSWORD_CHANGE_REQUIRED"},403);
  if(session.role!=="ops_manager")return json({error:"FORBIDDEN"},403);\n  if(request.method==="GET"&&url.pathname==="/admin/permissions/catalog")return json({permissions:PERMISSIONS});\n  if(request.method==="GET"&&url.pathname==="/admin/users")return await listUsers(env);\n  if(request.method==="POST"&&url.pathname==="/admin/users")return await createUser(request,env,session);\n  if(request.method==="POST"&&url.pathname==="/admin/users/update")return await updateUser(request,env,session);
  if(request.method==="GET"&&url.pathname==="/admin/devices")return await listDevices(env);
  if(request.method==="POST"&&url.pathname==="/admin/devices/decision")return await decideDevice(request,env,session);
  return json({error:"NOT_FOUND"},404);
 }catch{return json({error:"INTERNAL_ERROR"},500);}
}};
