import test from "node:test";
import assert from "node:assert/strict";
import { closePayrollPeriod } from "../src/payroll-close.ts";

function makeEnv({batchFails=false,periodStatus="open",batchChanges=null,hasApproval=true,approvedBy="deputy-user"}={}) {
 const calls=[];
 let currentStatus=periodStatus;
 const DB={
  prepare(sql){
   return {bind(...params){
    return {
     sql,params,
     async first(){
      if(sql.startsWith("SELECT request_hash,status,response_json FROM idempotency_keys"))return null;
      if(sql.startsWith("SELECT approved_by_user_id FROM payroll_period_approvals"))return hasApproval?{approved_by_user_id:approvedBy}:null;
      if(sql.startsWith("SELECT id,month_key,status FROM payroll_periods"))
       return {id:"123e4567-e89b-42d3-a456-426614174000",month_key:"2026-11",status:currentStatus};
      if(sql.startsWith("SELECT status FROM payroll_periods"))return {status:currentStatus};
      return null;
     },
     async all(){return {results:[]};}
    };
   }};
  },
  async batch(statements){
   calls.push(statements.map(x=>({sql:x.sql,params:x.params})));
   if(batchFails)throw new Error("D1 constraint rejected close");
   if(batchChanges){currentStatus="closed";return batchChanges.map(changes=>({meta:{changes}}));}
   return statements.map(()=>({meta:{changes:1}}));
  }
 };
 return {env:{DB},calls};
}
const actor={userId:"ops-user",role:"ops_manager",employeeId:null,mustChangePassword:false};
const request=()=>new Request("https://example.test/admin/payroll-periods/close",{
 method:"POST",headers:{"content-type":"application/json"},
 body:JSON.stringify({period_id:"123e4567-e89b-42d3-a456-426614174000",idempotency_key:"close-november-2026-01"})
});

test("closes an open period through one guarded D1 batch and records the Ops actor",async()=>{
 const {env,calls}=makeEnv();
 const response=await closePayrollPeriod(request(),env,actor);
 const data=await response.json();
 assert.equal(response.status,200);
 assert.equal(data.period.status,"closed");
 assert.equal(calls.length,1);
 assert.equal(calls[0].length,3);
 const insert=calls[0][0];
 assert.match(insert.sql,/INSERT INTO idempotency_keys[\s\S]*SELECT[\s\S]*WHERE EXISTS\(SELECT 1 FROM payroll_periods WHERE id=\? AND status='open'\)/);
 assert.deepEqual(insert.params.slice(4),["123e4567-e89b-42d3-a456-426614174000","ops-user","close-november-2026-01"]);
 const update=calls[0].find(x=>x.sql.startsWith("UPDATE payroll_periods"));
 assert.ok(update);
 assert.match(update.sql,/status='closed'[\s\S]*WHERE id=\? AND status='open'[\s\S]*EXISTS\(SELECT 1 FROM idempotency_keys/);
 assert.match(update.sql,/request_hash=\? AND status='processing'/);
 assert.deepEqual(update.params.slice(0,6),["ops-user",update.params[1],update.params[2],"123e4567-e89b-42d3-a456-426614174000","123e4567-e89b-42d3-a456-426614174000","ops-user"]);
 assert.deepEqual(update.params.slice(6),["ops-user","close-november-2026-01",update.params[8]]);
 assert.match(update.params[8],/^[0-9a-f]{64}$/);
});

test("does not persist a successful idempotency response when a competing close wins",async()=>{
 const {env,calls}=makeEnv({batchChanges:[0,0,0]});
 const response=await closePayrollPeriod(request(),env,actor);
 assert.equal(response.status,409);
 assert.deepEqual(await response.json(),{error:"PAYROLL_PERIOD_CLOSE_CONFLICT"});
 assert.equal(calls.length,1);
 assert.match(calls[0][0].sql,/WHERE EXISTS\(SELECT 1 FROM payroll_periods WHERE id=\? AND status='open'\)/);
});

test("returns a conflict when a database close guard rejects the period",async()=>{
 const {env}=makeEnv({batchFails:true});
 const response=await closePayrollPeriod(request(),env,actor);
 assert.equal(response.status,409);
 assert.deepEqual(await response.json(),{error:"PAYROLL_PERIOD_CLOSE_BLOCKED"});
});

test("does not attempt to close an already closed period",async()=>{
 const {env,calls}=makeEnv({periodStatus:"closed"});
 const response=await closePayrollPeriod(request(),env,actor);
 assert.equal(response.status,409);
 assert.deepEqual(await response.json(),{error:"PAYROLL_PERIOD_ALREADY_CLOSED"});
 assert.equal(calls.length,0);
});

test("rejects deputy_accounts from closing before touching the database",async()=>{
 const {env,calls}=makeEnv();
 const response=await closePayrollPeriod(request(),env,{...actor,role:"deputy_accounts"});
 assert.equal(response.status,403);
 assert.deepEqual(await response.json(),{error:"FORBIDDEN"});
 assert.equal(calls.length,0);
});

test("does not close a payroll period without Deputy Accounts approval",async()=>{
 const {env,calls}=makeEnv({hasApproval:false});
 const response=await closePayrollPeriod(request(),env,actor);
 assert.equal(response.status,409);
 assert.deepEqual(await response.json(),{error:"PAYROLL_DEPUTY_APPROVAL_REQUIRED"});
 assert.equal(calls.length,0);
});
test("prevents the approver from closing the same payroll period",async()=>{
 const {env,calls}=makeEnv({approvedBy:"ops-user"});
 const response=await closePayrollPeriod(request(),env,actor);
 assert.equal(response.status,403);
 assert.deepEqual(await response.json(),{error:"PAYROLL_SELF_APPROVAL_FORBIDDEN"});
 assert.equal(calls.length,0);
});
