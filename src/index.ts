import { login, logout, requireSession, changePassword, listDevices, decideDevice, type Env } from "./identity";
import { loadPermissions, PERMISSIONS } from "./authorization";
import { listUsers, createUser, updateUser } from "./users";
import { listEmployees } from "./employees";
import { listSites, listJobs, saveSite, saveJob, saveEmployee } from "./organization";
import { createShift, listShifts, assignShift, setSiteGeofence, punch, myAttendance, teamAttendance, reviewAttendance } from "./attendance";
import { requestWeeklyRest, listWeeklyRest, decideWeeklyRest } from "./weekly-rest";
import { listEmployeeWeeklyRest, setEmployeeWeeklyRest } from "./weekly-rest-schedule";
import { createPenalty, listPenalties, decidePenalty, listPenaltyRules, createPenaltyRule } from "./penalties";
import { createExpense, createAdminExpense, listDeductions, decideDeduction } from "./expenses";
import { createPayrollPeriod, listPayrollPeriods, createPayrollSnapshots, createPayrollDayCalculations, listPayrollDayCalculations, getPayrollReconciliation, createPayrollFinalPaySnapshots } from "./payroll";
import { closePayrollPeriod } from "./payroll-close";
import { approvePayrollPeriod } from "./payroll-approval";
import { getMyPayroll } from "./self-payroll";
import { createSalaryHistory } from "./salary-history";
import { freezePayrollRoster, listPayrollRoster } from "./payroll-roster";
import { createExtraShiftRequest, confirmExtraShiftRequest, decideExtraShiftRequest, createExtraShiftCatalog, addExtraShiftPrice, createBonusAward, listExtraShiftRequests, listBonusAwards, listExtraShiftCatalog } from "./extra-shifts";
const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff","referrer-policy":"no-referrer"}});
export default {async fetch(request:Request,env:Env):Promise<Response>{
 const url=new URL(request.url);
 try{
  if(request.method==="GET"&&url.pathname==="/health")return json({ok:true,service:"golden-shine-payroll"});
  if(request.method==="POST"&&url.pathname==="/auth/login")return await login(request,env);
  if(request.method==="POST"&&url.pathname==="/auth/logout")return await logout(request,env);
  const session=await requireSession(request,env);
  if(url.pathname==="/auth/me"&&request.method==="GET"){
   if(!session)return json({error:"UNAUTHORIZED"},401);
   return json({user:{id:session.userId,role:session.role,employee_id:session.employeeId,must_change_password:session.mustChangePassword}});
  }
  if(!session)return json({error:"UNAUTHORIZED"},401);
  if(request.method==="POST"&&url.pathname==="/auth/change-password")return await changePassword(request,env,session);
  // Forced password change blocks all administrative routes until completed.
  if(request.method==="GET"&&url.pathname==="/auth/permissions")return json({permissions:await loadPermissions(env,session)});
  if(session.mustChangePassword)return json({error:"PASSWORD_CHANGE_REQUIRED"},403);
  if(request.method==="GET"&&url.pathname==="/me/payroll")return await getMyPayroll(url,env,session);
  if(request.method==="GET"&&url.pathname==="/employees")return await listEmployees(request,env,session);
  if(request.method==="GET"&&url.pathname==="/sites")return await listSites(env,session);
  if(request.method==="GET"&&url.pathname==="/jobs")return await listJobs(env,session);
  if(request.method==="GET"&&url.pathname==="/shifts")return await listShifts(env,session);
  if(request.method==="POST"&&url.pathname==="/admin/shifts")return await createShift(request,env,session,false);
  if(request.method==="POST"&&url.pathname==="/admin/shifts/update")return await createShift(request,env,session,true);
  if(request.method==="POST"&&url.pathname==="/admin/shift-assignments")return await assignShift(request,env,session);
  if(request.method==="POST"&&url.pathname==="/admin/sites/geofence")return await setSiteGeofence(request,env,session);
  if(request.method==="POST"&&url.pathname==="/attendance/punch")return await punch(request,env,session);
  if(request.method==="GET"&&url.pathname==="/attendance/me")return await myAttendance(url,env,session);
  if(request.method==="GET"&&url.pathname==="/attendance/team")return await teamAttendance(url,env,session);
  if(request.method==="POST"&&url.pathname==="/attendance/review")return await reviewAttendance(request,env,session);
  if(request.method==="POST"&&url.pathname==="/leave/weekly-rest")return await requestWeeklyRest(request,env,session);
  if(request.method==="GET"&&(url.pathname==="/leave/mine"||url.pathname==="/leave/team"))return await listWeeklyRest(url,env,session);
  if(request.method==="POST"&&url.pathname==="/leave/weekly-rest/review")return await decideWeeklyRest(request,env,session);
  if(request.method==="GET"&&url.pathname==="/admin/employee-weekly-rest")return await listEmployeeWeeklyRest(url,env,session);
   if(request.method==="POST"&&url.pathname==="/admin/employee-weekly-rest")return await setEmployeeWeeklyRest(request,env,session);
   if(request.method==="POST"&&url.pathname==="/admin/employee-salaries")return await createSalaryHistory(request,env,session);
  if(request.method==="GET"&&url.pathname==="/admin/payroll-periods")return await listPayrollPeriods(url,env,session);
  if(request.method==="POST"&&url.pathname==="/admin/payroll-periods")return await createPayrollPeriod(request,env,session);
  if(request.method==="POST"&&url.pathname==="/admin/payroll-periods/roster")return await freezePayrollRoster(request,env,session);
  if(request.method==="GET"&&url.pathname==="/admin/payroll-periods/roster")return await listPayrollRoster(url,env,session);
  if(request.method==="POST"&&url.pathname==="/admin/payroll-periods/snapshots")return await createPayrollSnapshots(request,env,session);
  if(request.method==="POST"&&url.pathname==="/admin/payroll-periods/calculate")return await createPayrollDayCalculations(request,env,session);
  if(request.method==="POST"&&url.pathname==="/admin/payroll-periods/final-pay")return await createPayrollFinalPaySnapshots(request,env,session);
  if(request.method==="POST"&&url.pathname==="/admin/payroll-periods/approve")return await approvePayrollPeriod(request,env,session);
  if(request.method==="POST"&&url.pathname==="/admin/payroll-periods/close")return await closePayrollPeriod(request,env,session);
  if(request.method==="GET"&&url.pathname==="/admin/payroll-periods/calculations")return await listPayrollDayCalculations(url,env,session);
  if(request.method==="GET"&&(url.pathname==="/admin/payroll-periods/reconciliation"||url.pathname==="/admin/payroll-periods/close-report"))return await getPayrollReconciliation(url,env,session);
  if(request.method==="GET"&&url.pathname==="/finance/deductions")return await listDeductions(url,env,session);
  if(request.method==="POST"&&url.pathname==="/finance/extra-shifts")return await createExtraShiftRequest(request,env,session);
  if(request.method==="POST"&&url.pathname==="/finance/extra-shifts/confirm")return await confirmExtraShiftRequest(request,env,session);
  if(request.method==="POST"&&url.pathname==="/finance/extra-shifts/decision")return await decideExtraShiftRequest(request,env,session);
  if(request.method==="GET"&&url.pathname==="/finance/extra-shifts")return await listExtraShiftRequests(url,env,session);
  if(request.method==="GET"&&url.pathname==="/finance/extra-shifts/catalog")return await listExtraShiftCatalog(url,env,session);
  if(request.method==="POST"&&url.pathname==="/admin/extra-shifts/catalog")return await createExtraShiftCatalog(request,env,session);
  if(request.method==="POST"&&url.pathname==="/admin/extra-shifts/prices")return await addExtraShiftPrice(request,env,session);
  if(request.method==="POST"&&url.pathname==="/admin/bonuses")return await createBonusAward(request,env,session);
  if(request.method==="GET"&&url.pathname==="/finance/bonuses")return await listBonusAwards(url,env,session);
  if(request.method==="POST"&&url.pathname==="/finance/expenses")return await createExpense(request,env,session);
  if(request.method==="POST"&&url.pathname==="/admin/expenses")return await createAdminExpense(request,env,session);
  if(request.method==="POST"&&url.pathname==="/finance/deductions/decision")return await decideDeduction(request,env,session);
  if(request.method==="GET"&&url.pathname==="/finance/penalties")return await listPenalties(url,env,session);
  if(request.method==="GET"&&url.pathname==="/finance/penalty-rules")return await listPenaltyRules(url,env,session);
  if(request.method==="POST"&&url.pathname==="/admin/penalty-rules")return await createPenaltyRule(request,env,session);
  if(request.method==="POST"&&url.pathname==="/finance/penalties")return await createPenalty(request,env,session);
  if(request.method==="POST"&&url.pathname==="/finance/penalties/decision")return await decidePenalty(request,env,session);
  if(request.method==="POST"&&url.pathname==="/admin/sites")return await saveSite(request,env,session,false);
  if(request.method==="POST"&&url.pathname==="/admin/sites/update")return await saveSite(request,env,session,true);
  if(request.method==="POST"&&url.pathname==="/admin/jobs")return await saveJob(request,env,session,false);
  if(request.method==="POST"&&url.pathname==="/admin/jobs/update")return await saveJob(request,env,session,true);
  if(request.method==="POST"&&url.pathname==="/admin/employees")return await saveEmployee(request,env,session,false);
  if(request.method==="POST"&&url.pathname==="/admin/employees/update")return await saveEmployee(request,env,session,true);
  if(session.role!=="ops_manager")return json({error:"FORBIDDEN"},403);
  const adminPermissions=await loadPermissions(env,session);
  if(request.method==="GET"&&url.pathname==="/admin/permissions/catalog"){
   if(!adminPermissions.includes("permissions.read"))return json({error:"FORBIDDEN"},403);
   return json({permissions:PERMISSIONS});
  }
  if(request.method==="GET"&&url.pathname==="/admin/users"){
   if(!adminPermissions.includes("users.read"))return json({error:"FORBIDDEN"},403);
   return await listUsers(env);
  }
  if(request.method==="POST"&&url.pathname==="/admin/users"){
   if(!adminPermissions.includes("users.manage"))return json({error:"FORBIDDEN"},403);
   return await createUser(request,env,session);
  }
  if(request.method==="POST"&&url.pathname==="/admin/users/update"){
   if(!adminPermissions.includes("users.manage"))return json({error:"FORBIDDEN"},403);
   return await updateUser(request,env,session);
  }
  if(request.method==="GET"&&url.pathname==="/admin/devices"){
   if(!adminPermissions.includes("devices.manage"))return json({error:"FORBIDDEN"},403);
   return await listDevices(env);
  }
  if(request.method==="POST"&&url.pathname==="/admin/devices/decision"){
   if(!adminPermissions.includes("devices.manage"))return json({error:"FORBIDDEN"},403);
   return await decideDevice(request,env,session);
  }
  return json({error:"NOT_FOUND"},404);
 }catch{return json({error:"INTERNAL_ERROR"},500);}
}};
