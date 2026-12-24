export const PERMISSIONS=["self.view","self.attendance.read","self.payroll.read","requests.add","attendance.punch","employees.read","employees.manage","users.read","users.manage","permissions.read","permissions.manage","devices.manage","sites.read","sites.manage","shifts.manage","attendance.read","attendance.review","attendance.edit","leave.read","leave.decide","expenses.read","expenses.review","expenses.decide","expenses.admin","penalties.read","penalties.create","penalties.decide","penalties.manage","bonuses.manage","extra_shifts.manage","payroll.read","payroll.review","payroll.close_report","payroll.approve","payroll.calculate","payroll.close","payroll.adjust","reports.read","money.read","attachments.read","audit.read","notifications.manage","weekly_rest.manage","extra_shifts.request","extra_shifts.confirm","extra_shifts.read","bonuses.read"] as const;
const ALL=new Set<string>(PERMISSIONS);
const CEILING:Record<string,Set<string>>={ops_manager:ALL,employee:new Set(["self.view","self.attendance.read","self.payroll.read","requests.add","attendance.punch","leave.read","extra_shifts.request","extra_shifts.read","bonuses.read"]),general_supervisor:new Set(["self.view","self.attendance.read","requests.add","attendance.punch","employees.read","sites.read","attendance.read","attendance.review","attendance.edit","leave.read","expenses.review","penalties.create","extra_shifts.confirm","extra_shifts.read","bonuses.read"]),gm:new Set(["self.view","employees.read","users.read","sites.read","attendance.read","leave.read","expenses.read","penalties.read","bonuses.read","extra_shifts.read","payroll.read","reports.read","money.read","audit.read"]),deputy_accounts:new Set(["self.view","employees.read","users.read","sites.read","attendance.read","leave.read","expenses.read","penalties.read","bonuses.read","extra_shifts.read","payroll.read","payroll.review","payroll.close_report","payroll.approve","reports.read","money.read","audit.read"])};
export function effectivePermissions(role:string,overrides:Array<{permission_key:string;effect:string}>):string[]{const ceiling=CEILING[role]||new Set<string>();const out=new Set(ceiling);for(const x of overrides){if(ceiling.has(x.permission_key)&&x.effect==="revoke")out.delete(x.permission_key);}return [...out].sort();}
export async function loadPermissions(env:{DB:D1Database},session:{userId:string;role:string}):Promise<string[]>{const r=await env.DB.prepare("SELECT permission_key,effect FROM user_permission_overrides WHERE user_id=?").bind(session.userId).all<{permission_key:string;effect:string}>();return effectivePermissions(session.role,r.results||[]);}

export function adminRoutePermission(method:string,path:string):string|null{
 if(method==="GET"&&path==="/admin/permissions/catalog")return "permissions.read";
 if(method==="GET"&&path==="/admin/users")return "users.read";
 if(method==="POST"&&(path==="/admin/users"||path==="/admin/users/update"))return "users.manage";
 if((method==="GET"&&path==="/admin/devices")||(method==="POST"&&path==="/admin/devices/decision"))return "devices.manage";
 return null;
}

export function isSelfApproval(actor:{userId:string;employeeId:string|null},targetEmployeeId:string,createdByUserId:string):boolean{
 return actor.userId===createdByUserId||(actor.employeeId!==null&&actor.employeeId===targetEmployeeId);
}
