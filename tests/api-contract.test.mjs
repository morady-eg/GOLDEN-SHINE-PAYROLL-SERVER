import assert from "node:assert/strict";
import { test } from "node:test";
import { API_VERSION, MAX_BODY_BYTES, REQUEST_TIMEOUT_MS, canonicalPath, fail, requestedVersion, withTimeout } from "../src/api.ts";

// The API contract every route shares: one version, one body limit, one timeout, a request id on
// every answer, and a version prefix that is accepted but not required.

test("the version prefix is accepted and stripped, and the bare path still works",()=>{
 assert.equal(canonicalPath("/v1/employees"),"/employees");
 assert.equal(canonicalPath("/v2/admin/users"),"/admin/users");
 assert.equal(canonicalPath("/employees"),"/employees");
 assert.equal(canonicalPath("/v1"),"/v1","a bare /v1 is not a route");
 assert.equal(requestedVersion("/v1/employees"),"1");
 assert.equal(requestedVersion("/employees"),null);
 assert.equal(API_VERSION,"1");
});

test("one body limit for every route, and it is not tiny",()=>{
 assert.equal(MAX_BODY_BYTES,64*1024);
 assert.ok(MAX_BODY_BYTES>=16*1024,"a normal payroll request fits");
});

test("a refusal carries the request id",async()=>{
 const response=fail(404,"NOT_FOUND","req-123");
 assert.equal(response.status,404);
 assert.deepEqual(await response.json(),{error:"NOT_FOUND",request_id:"req-123"});
});

test("a request that outlives the timeout answers 504 and the work stops being awaited",async()=>{
 const slow=new Promise(resolve=>setTimeout(()=>resolve(new Response("late")),200));
 const started=Date.now();
 const result=await withTimeout(slow,"req-456",20);
 assert.ok(result instanceof Response);
 assert.equal(result.status,504);
 assert.deepEqual(await result.json(),{error:"REQUEST_TIMEOUT",request_id:"req-456"});
 assert.ok(Date.now()-started<150,"it answers before the slow work finishes");
 assert.equal(REQUEST_TIMEOUT_MS,25_000);
});

test("a fast request is returned untouched",async()=>{
 const quick=Promise.resolve(new Response("ok"));
 const result=await withTimeout(quick,"req-789",1000);
 assert.equal(await result.text(),"ok");
});
