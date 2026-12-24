import { login, logout, requireSession, type Env } from "./identity";

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: {
    "content-type":"application/json; charset=utf-8", "cache-control":"no-store",
    "x-content-type-options":"nosniff", "referrer-policy":"no-referrer"
  }});

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    try {
      if (request.method === "GET" && url.pathname === "/health")
        return json({ok:true,service:"golden-shine-payroll"});
      if (request.method === "POST" && url.pathname === "/auth/login") return await login(request, env);
      if (request.method === "POST" && url.pathname === "/auth/logout") return await logout(request, env);
      if (request.method === "GET" && url.pathname === "/auth/me") {
        const session = await requireSession(request, env);
        if (!session) return json({error:"UNAUTHORIZED"},401);
        return json({user:{id:session.userId,role:session.role,employee_id:session.employeeId,must_change_password:session.mustChangePassword}});
      }
      return json({error:"NOT_FOUND"},404);
    } catch {
      // Do not leak SQL, credentials, tokens, or internal exception details.
      return json({error:"INTERNAL_ERROR"},500);
    }
  }
};
