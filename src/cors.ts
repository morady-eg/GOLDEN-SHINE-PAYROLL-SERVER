import type { Env } from "./identity";

function allowedOrigin(origin:string,env:Pick<Env,"CORS_ALLOWED_ORIGINS">):string|null{
 // Closed by default: with no configuration the browser gets no CORS headers at all. The apps are
 // native and need none; a page that has a token is the case this closes.
 const configured=(env.CORS_ALLOWED_ORIGINS??"").split(",").map(x=>x.trim()).filter(Boolean);
 if(configured.includes("*"))return "*";
 return configured.includes(origin)?origin:null;
}

export function withCors(response:Response,request:Request,env:Pick<Env,"CORS_ALLOWED_ORIGINS">):Response{
 const origin=request.headers.get("Origin");
 if(!origin)return response;
 const allowed=allowedOrigin(origin,env);
 if(!allowed)return response;
 const headers=new Headers(response.headers);
 headers.set("Access-Control-Allow-Origin",allowed);
 headers.set("Access-Control-Allow-Methods","GET, POST, OPTIONS");
 headers.set("Access-Control-Allow-Headers","Authorization, Content-Type, X-Request-Id");
 headers.set("Access-Control-Max-Age","86400");
 if(allowed!=="*")headers.append("Vary","Origin");
 return new Response(response.body,{status:response.status,statusText:response.statusText,headers});
}

export function preflightResponse(request:Request,env:Pick<Env,"CORS_ALLOWED_ORIGINS">):Response|null{
 if(request.method!=="OPTIONS")return null;
 const origin=request.headers.get("Origin");
 if(!origin)return new Response(null,{status:204});
 const allowed=allowedOrigin(origin,env);
 if(!allowed)return new Response(JSON.stringify({error:"CORS_ORIGIN_NOT_ALLOWED"}),{
  status:403,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store"}
 });
 return withCors(new Response(null,{status:204}),request,env);
}
