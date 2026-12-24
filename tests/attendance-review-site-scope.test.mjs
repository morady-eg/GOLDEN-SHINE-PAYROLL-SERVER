import assert from "node:assert/strict";
import test from "node:test";
import { reviewAttendance } from "../src/attendance.ts";

const supervisorId = "10000000-0000-4000-8000-000000000001";
const employeeId = "20000000-0000-4000-8000-000000000002";
const attendanceId = "30000000-0000-4000-8000-000000000003";
const siteA = "40000000-0000-4000-8000-000000000004";
const siteB = "50000000-0000-4000-8000-000000000005";

function fixture(row) {
  let writes = 0;
  const DB = {
    prepare(sql) {
      return {
        bind() {
          return {
            all: async () => ({ results: [] }),
            first: async () => sql.includes("FROM attendance_days") ? row : null,
            run: async () => ({ meta: { changes: 1 } })
          };
        }
      };
    },
    batch: async () => { writes++; return [{ meta: { changes: 1 } }, { meta: { changes: 1 } }]; }
  };
  return { env: { DB }, writes: () => writes };
}

function request() {
  return new Request("https://local.test/attendance/review", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ attendance_id: attendanceId, decision: "accept" })
  });
}

const baseRow = {
  id: attendanceId, employee_id: employeeId, site_id: siteA,
  status: "pending_review", clock_in_at: "2026-12-24T06:00:00Z",
  clock_out_at: "2026-12-24T15:00:00Z",
  supervisor_employee_id: supervisorId, employee_site_id: siteA,
  supervisor_site_id: siteA
};
const supervisor = {
  userId: "60000000-0000-4000-8000-000000000006",
  role: "general_supervisor", employeeId: supervisorId,
  mustChangePassword: false, tokenVersion: 1
};

test("supervisor can review a pending attendance record within the same site", async () => {
  const f = fixture({ ...baseRow });
  const response = await reviewAttendance(request(), f.env, supervisor);
  assert.equal(response.status, 200);
  assert.equal(f.writes(), 1);
});

test("supervisor cannot review a direct report whose current site differs", async () => {
  const f = fixture({ ...baseRow, employee_site_id: siteB, supervisor_site_id: siteA });
  const response = await reviewAttendance(request(), f.env, supervisor);
  assert.equal(response.status, 403);
  assert.equal(f.writes(), 0);
});

test("supervisor cannot review an attendance snapshot from another site", async () => {
  const f = fixture({ ...baseRow, site_id: siteB });
  const response = await reviewAttendance(request(), f.env, supervisor);
  assert.equal(response.status, 403);
  assert.equal(f.writes(), 0);
});

test("ops review is not constrained by supervisor site scope", async () => {
  const f = fixture({ ...baseRow, employee_site_id: siteB, supervisor_site_id: siteA });
  const ops = { ...supervisor, userId: "70000000-0000-4000-8000-000000000007",
    role: "ops_manager", employeeId: null };
  const response = await reviewAttendance(request(), f.env, ops);
  assert.equal(response.status, 200);
  assert.equal(f.writes(), 1);
});
