import test from "node:test";
import assert from "node:assert/strict";
import { listUsers, createUser, updateUser } from "../src/users.ts";
import { listDevices, decideDevice } from "../src/identity.ts";
import { listGeneralSupervisorAssignments, mutateGeneralSupervisorAssignment } from "../src/supervisor-assignments.ts";

const ops={userId:"11111111-1111-4111-8111-111111111111",role:"ops_manager",employeeId:null,mustChangePassword:false,tokenVersion:1};
function envWithRevoked(permission){
 const DB={prepare(sql){return {bind(){return this;},async all(){
  if(sql.startsWith("SELECT permission_key,effect FROM user_permission_overrides"))return {results:[{permission_key:permission,effect:"revoke"}]};
  throw new Error("Unexpected query after denied permission: "+sql);
 }};}};
 return {DB};
}
const req=(path,body={})=>new Request("https://local.test"+path,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});

test("users.read revocation blocks the user directory",async()=>{
 const response=await listUsers(envWithRevoked("users.read"),ops);
 assert.equal(response.status,403);
 assert.equal((await response.json()).error,"FORBIDDEN");
});

test("users.manage revocation blocks user creation and updates",async()=>{
 const env=envWithRevoked("users.manage");
 const create=await createUser(req("/admin/users",{username:"new.employee",role:"employee",initial_password:"StrongPass123"}),env,ops);
 const update=await updateUser(req("/admin/users/update",{user_id:"22222222-2222-4222-8222-222222222222",is_active:false}),env,ops);
 assert.equal(create.status,403);
 assert.equal(update.status,403);
});

test("devices.manage revocation blocks device listing and decisions",async()=>{
 const env=envWithRevoked("devices.manage");
 const list=await listDevices(env,ops);
 const decide=await decideDevice(req("/admin/devices/decision",{device_id:"22222222-2222-4222-8222-222222222222",decision:"approve"}),env,ops);
 assert.equal(list.status,403);
 assert.equal(decide.status,403);
});

test("user permission revocations also block supervisor assignment reads and writes",async()=>{
 const read=await listGeneralSupervisorAssignments(envWithRevoked("users.read"),ops);
 const write=await mutateGeneralSupervisorAssignment(req("/admin/general-supervisor-assignments",{action:"assign",supervisor_user_id:"22222222-2222-4222-8222-222222222222",employee_id:"33333333-3333-4333-8333-333333333333"}),envWithRevoked("users.manage"),ops);
 assert.equal(read.status,403);
 assert.equal(write.status,403);
});
