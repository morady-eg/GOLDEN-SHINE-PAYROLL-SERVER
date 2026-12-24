import type { Env, Session } from "./identity";
import { loadPermissions } from "./authorization";

const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer"
    }
  });

type EmployeeRow = {
  id: string;
  employee_code: string;
  full_name: string;
  job_id: string;
  job_title: string;
  site_id: string;
  site_name: string;
  supervisor_employee_id: string | null;
  employment_status: string;
  hired_at: string | null;
  terminated_at: string | null;
};

export async function listEmployees(request: Request, env: Env, session: Session): Promise<Response> {
  const permissions = await loadPermissions(env, session);
  if (!permissions.includes("employees.read")) return reply({ error: "FORBIDDEN" }, 403);

  const url = new URL(request.url);
  const rawLimit = Number(url.searchParams.get("limit") ?? "50");
  const rawOffset = Number(url.searchParams.get("offset") ?? "0");
  if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 100 ||
      !Number.isInteger(rawOffset) || rawOffset < 0 || rawOffset > 100000) {
    return reply({ error: "INVALID_PAGINATION" }, 400);
  }

  const search = (url.searchParams.get("q") ?? "").trim();
  if (search.length > 80) return reply({ error: "INVALID_SEARCH" }, 400);

  const conditions: string[] = [];
  const bindings: (string | number)[] = [];

  // General supervisors can only see themselves and their directly assigned
  // employees. A client-supplied site or supervisor ID is never trusted.
  if (session.role === "general_supervisor") {
    if (!session.employeeId) return reply({ employees: [], limit: rawLimit, offset: rawOffset });
    conditions.push("(e.id = ? OR e.supervisor_employee_id = ?)");
    conditions.push("e.site_id = (SELECT site_id FROM employees WHERE id = ? AND employment_status = 'active')");
    bindings.push(session.employeeId, session.employeeId, session.employeeId);
  } else if (session.role !== "ops_manager" && session.role !== "gm" && session.role !== "deputy_accounts") {
    return reply({ error: "FORBIDDEN" }, 403);
  }

  const siteId = url.searchParams.get("site_id");
  if (siteId && session.role !== "general_supervisor") {
    if (!/^[0-9a-f-]{36}$/i.test(siteId)) return reply({ error: "INVALID_SITE" }, 400);
    conditions.push("e.site_id = ?");
    bindings.push(siteId);
  }

  if (search) {
    conditions.push("(e.employee_code LIKE ? ESCAPE '!' OR e.full_name LIKE ? ESCAPE '!')");
    const escaped = search.replace(/[!%_]/g, "!$&");
    bindings.push("%" + escaped + "%", "%" + escaped + "%");
  }

  const where = conditions.length ? "WHERE " + conditions.join(" AND ") : "";
  const sql = `SELECT e.id,e.employee_code,e.full_name,e.job_id,j.title AS job_title,
      e.site_id,s.name AS site_name,e.supervisor_employee_id,
      e.employment_status,e.hired_at,e.terminated_at
    FROM employees e
    JOIN jobs j ON j.id=e.job_id
    JOIN sites s ON s.id=e.site_id
    ${where}
    ORDER BY e.employee_code
    LIMIT ? OFFSET ?`;
  bindings.push(rawLimit, rawOffset);

  const result = await env.DB.prepare(sql).bind(...bindings).all<EmployeeRow>();
  return reply({ employees: result.results ?? [], limit: rawLimit, offset: rawOffset });
}
