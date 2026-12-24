import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const attendanceSource = await readFile(new URL("../src/attendance.ts", import.meta.url), "utf8");

function section(name, nextName) {
  const start = attendanceSource.indexOf("export async function " + name);
  assert.notEqual(start, -1, "Missing function " + name);
  const end = nextName
    ? attendanceSource.indexOf("export async function " + nextName, start)
    : attendanceSource.length;
  assert.notEqual(end, -1, "Missing following function " + nextName);
  return attendanceSource.slice(start, end);
}

test("general supervisor review is authorized by direct reporting line, not site", () => {
  const source = section("reviewAttendance");
  assert.match(source, /row\.supervisor_employee_id\s*!==\s*actor\.employeeId/);
  assert.doesNotMatch(source, /supervisor_site_id|employee_site_id|site_id\s*===|site_id\s*!==/);
  assert.match(source, /else if\(actor\.role!==\"ops_manager\"\)/);
});

test("general supervisor team attendance includes direct reports across sites", () => {
  const source = section("teamAttendance", "reviewAttendance");
  assert.match(source, /a\.employee_id IN \(SELECT id FROM employees WHERE supervisor_employee_id=\?\)/);
  assert.doesNotMatch(source, /a\.site_id\s*=/);
});

test("missing supervisor employee link fails closed", () => {
  const source = section("teamAttendance", "reviewAttendance");
  assert.match(source, /if\(!actor\.employeeId\)return json\(\{attendance:\[\]\}\)/);
});
