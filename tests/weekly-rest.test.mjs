import test from "node:test";
import assert from "node:assert/strict";
import { decideWeeklyRest } from "../src/weekly-rest.ts";

test("refuses a second approved weekly rest request for the same employee week",async()=>{
 const employeeId="223e4567-e89b-42d3-a456-426614174000";
 const current={id:"323e4567-e89b-42d3-a456-426614174000",employee_id:employeeId,
  requested_by_user_id:"employee-user",status:"pending_ops",rest_date:"2026-12-30",week_start:"2026-12-28"};
 let batches=0;
 const DB={prepare(sql){return {bind(){return this;},
  async all(){return {results:[]};},
  async first(){
   if(sql.startsWith("SELECT id,employee_id,requested_by_user_id,status,rest_date,week_start"))return current;
   if(sql.startsWith("SELECT id FROM weekly_rest_requests WHERE employee_id="))return {id:"already-approved"};
   return null;
  }
 };},async batch(){batches++;throw new Error("must not run");}};
 const response=await decideWeeklyRest(new Request("https://local.test/leave/weekly-rest/review",{
  method:"POST",headers:{"content-type":"application/json"},
  body:JSON.stringify({request_id:current.id,decision:"approve"})
 }),{DB},{userId:"ops-user",role:"ops_manager",employeeId:null,mustChangePassword:false,tokenVersion:1});
 assert.equal(response.status,409);
 assert.equal((await response.json()).error,"WEEKLY_REST_ALREADY_APPROVED");
 assert.equal(batches,0);
});
