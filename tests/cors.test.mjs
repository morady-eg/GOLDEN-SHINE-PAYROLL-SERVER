import test from "node:test";
import assert from "node:assert/strict";
import { preflightResponse, withCors } from "../src/cors.ts";

test("allows browser preflight before authentication and exposes required headers",()=>{
 const req=new Request("https://api.example.test/finance/expenses",{method:"OPTIONS",headers:{
  Origin:"https://admin.example.test",
  "Access-Control-Request-Method":"POST",
  "Access-Control-Request-Headers":"authorization,content-type"
 }});
 const response=preflightResponse(req,{CORS_ALLOWED_ORIGINS:"https://admin.example.test"});
 assert.equal(response.status,204);
 assert.equal(response.headers.get("Access-Control-Allow-Origin"),"https://admin.example.test");
 assert.equal(response.headers.get("Access-Control-Allow-Headers"),"Authorization, Content-Type, X-Request-Id");
});

test("rejects an origin outside the configured allowlist",()=>{
 const req=new Request("https://api.example.test/health",{method:"OPTIONS",headers:{Origin:"https://evil.example"}});
 assert.equal(preflightResponse(req,{CORS_ALLOWED_ORIGINS:"https://admin.example.test"}).status,403);
});

test("is closed by default: no configuration means no CORS headers",()=>{
 const req=new Request("https://api.example.test/health",{headers:{Origin:"https://admin.example.test"}});
 const response=withCors(new Response("ok"),req,{});
 assert.equal(response.headers.get("Access-Control-Allow-Origin"),null,"an unconfigured server allows no origin");
 const preflight=new Request("https://api.example.test/health",{method:"OPTIONS",headers:{Origin:"https://admin.example.test"}});
 assert.equal(preflightResponse(preflight,{}).status,403,"a preflight from an unlisted origin is refused");
});
