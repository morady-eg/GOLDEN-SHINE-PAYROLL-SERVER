import type { Env, Session } from "./identity.ts";
import { attendanceReport } from "./reports.ts";
import { buildReportPdf, formatCount, type ReportSpec } from "./pdf-report.ts";

// The attendance report as a PDF. The numbers come from the same handler that answers the JSON
// report, so the two can never disagree.

const pdf=(bytes:Uint8Array,filename:string)=>new Response(bytes as unknown as BodyInit,{status:200,headers:{
 "content-type":"application/pdf",
 "content-disposition":`inline; filename="${filename}"`,
 "cache-control":"no-store",
 "x-content-type-options":"nosniff",
}});

export async function attendanceReportPdf(url:URL,env:Env,actor:Session){
 const json=await attendanceReport(url,env,actor);
 if(json.status!==200)return json;
 const data=await json.json() as {
  from:string;to:string;rows:number;
  daily:{date:string;total:number;accepted:number;pending_review:number;rejected:number;late_minutes:number}[];
  employees:{employee_code:string;full_name:string;accepted:number;pending_review:number;rejected:number;late_minutes:number}[];
 };
 const spec:ReportSpec={
  title:"تقرير الحضور",
  meta:[["الفترة",`${data.from} إلى ${data.to}`],["عدد السجلات",formatCount(data.rows)]],
  columns:[
   {label:"التاريخ",width:92},
   {label:"أيام مقبولة",width:96},
   {label:"قيد المراجعة",width:96},
   {label:"مرفوضة",width:78},
   {label:"دقائق التأخير",width:100},
  ],
  rows:data.daily.map(day=>[day.date,formatCount(day.accepted),formatCount(day.pending_review),formatCount(day.rejected),formatCount(day.late_minutes)]),
 };
 return pdf(await buildReportPdf(spec),`attendance-${data.from}-${data.to}.pdf`);
}
