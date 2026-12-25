import test from "node:test";
import assert from "node:assert/strict";
import { derivePayableDays } from "../src/payroll-days.ts";

const assignment = { effective_from: "2025-01-01", effective_to: null, start_time: "09:00", end_time: "17:00" };
const schedule = { effective_from: "2025-01-01", day_of_week: 5 };
const base = {
  month_key: "2026-01",
  hired_at: "2025-12-01",
  now_iso: "2026-02-02T12:00:00Z",
  timezone: "Africa/Cairo",
  rest_schedules: [schedule],
  shift_assignments: [assignment],
  attendance: [],
  weekly_rest_requests: []
};
function dates(first, last) {
  const out=[];
  for(let d=new Date(first+"T12:00:00Z");d.toISOString().slice(0,10)<=last;d.setUTCDate(d.getUTCDate()+1)) out.push(d.toISOString().slice(0,10));
  return out;
}
function acceptedForWorkingDays(input, first, last) {
  const rest = new Set(input.rest_schedules.map(s=>s.day_of_week));
  input.attendance = dates(first,last).filter(d=>{
    const weekday=new Date(d+"T12:00:00Z").getUTCDay();
    return !rest.has(weekday);
  }).map(work_date=>({work_date,status:"accepted"}));
}

test("full calendar month pays the 30-day basis when there are no absences",()=>{
  const input=structuredClone(base);
  acceptedForWorkingDays(input,"2026-01-01","2026-01-31");
  const result=derivePayableDays(input);
  assert.equal(result.ready,true);
  if(result.ready) {
    assert.equal(result.mode,"full_month_30_day_basis");
    assert.equal(result.payable_days,30);
    assert.equal(result.absence_days,0);
    assert.equal(result.paid_rest_dates.length,5);
    assert.deepEqual(result.excluded_calendar_dates,["2026-01-31"]);
  }
});

test("February still uses the full 30-day payroll basis",()=>{
  const input=structuredClone(base);
  input.month_key="2026-02";
  input.now_iso="2026-03-02T12:00:00Z";
  input.rest_schedules=[{effective_from:"2026-02-01",day_of_week:5}];
  acceptedForWorkingDays(input,"2026-02-01","2026-02-28");
  const result=derivePayableDays(input);
  assert.equal(result.ready,true);
  if(result.ready) {
    assert.equal(result.payable_days,30);
    assert.equal(result.absence_days,0);
    assert.equal(result.paid_rest_dates.length,4);
    assert.deepEqual(result.excluded_calendar_dates,[]);
  }
});

test("leap-year February also pays the full 30-day basis",()=>{
  const input=structuredClone(base);
  input.month_key="2028-02";
  input.now_iso="2028-03-02T12:00:00Z";
  input.rest_schedules=[{effective_from:"2028-02-01",day_of_week:5}];
  acceptedForWorkingDays(input,"2028-02-01","2028-02-29");
  const result=derivePayableDays(input);
  assert.equal(result.ready,true);
  if(result.ready) {
    assert.equal(result.payable_days,30);
    assert.equal(result.absence_days,0);
    assert.deepEqual(result.excluded_calendar_dates,[]);
  }
});

test("a partial hire in a 28-day February is prorated by actual payable dates over 30",()=>{
  const input=structuredClone(base);
  input.month_key="2026-02";
  input.now_iso="2026-03-02T12:00:00Z";
  input.hired_at="2026-02-15";
  input.rest_schedules=[{effective_from:"2026-02-15",day_of_week:5}];
  acceptedForWorkingDays(input,"2026-02-15","2026-02-28");
  const result=derivePayableDays(input);
  assert.equal(result.ready,true);
  if(result.ready) {
    assert.equal(result.mode,"partial_hire_attendance_plus_rest");
    assert.equal(result.payable_days,14);
    assert.deepEqual(result.excluded_calendar_dates,[]);
  }
});

test("a full month in a 31-day month does not pay extra for day 31 but deducts absence on it",()=>{
  const input=structuredClone(base);
  acceptedForWorkingDays(input,"2026-01-01","2026-01-31");
  input.attendance.find(x=>x.work_date==="2026-01-05").status="rejected";
  input.attendance.find(x=>x.work_date==="2026-01-31").status="rejected";
  const result=derivePayableDays(input);
  assert.equal(result.ready,true);
  if(result.ready) {
    assert.equal(result.payable_days,28);
    assert.equal(result.absence_days,2);
    assert.deepEqual(result.absence_dates,["2026-01-05","2026-01-31"]);
    assert.deepEqual(result.excluded_calendar_dates,["2026-01-31"]);
  }
});


test("absence only on day 31 deducts one daily rate while working day 31 adds no pay",()=>{
  const input=structuredClone(base);
  acceptedForWorkingDays(input,"2026-01-01","2026-01-31");
  const worked=derivePayableDays(structuredClone(input));
  assert.equal(worked.ready,true);
  if(worked.ready) {
    assert.equal(worked.payable_days,30);
    assert.equal(worked.present_dates.includes("2026-01-31"),true);
    assert.deepEqual(worked.excluded_calendar_dates,["2026-01-31"]);
  }
  input.attendance.find(x=>x.work_date==="2026-01-31").status="rejected";
  const absent=derivePayableDays(input);
  assert.equal(absent.ready,true);
  if(absent.ready) {
    assert.equal(absent.payable_days,29);
    assert.equal(absent.absence_days,1);
    assert.deepEqual(absent.absence_dates,["2026-01-31"]);
  }
});

test("a partial hire after the first day includes day 31 within at most 30 actual payable dates",()=>{
  const input=structuredClone(base);
  input.hired_at="2026-01-15";
  input.rest_schedules=[{effective_from:"2026-01-15",day_of_week:5}];
  acceptedForWorkingDays(input,"2026-01-15","2026-01-31");
  const result=derivePayableDays(input);
  assert.equal(result.ready,true);
  if(result.ready) {
    assert.equal(result.mode,"partial_hire_attendance_plus_rest");
    assert.equal(result.payable_days,17);
    assert.deepEqual(result.excluded_calendar_dates,[]);
  }
});

test("full month deducts only a rejected or closed-window absent workday",()=>{
  const input=structuredClone(base);
  input.month_key="2026-04";
  input.now_iso="2026-05-02T12:00:00Z";
  input.rest_schedules=[{effective_from:"2026-04-01",day_of_week:5}];
  acceptedForWorkingDays(input,"2026-04-01","2026-04-30");
  input.attendance.find(x=>x.work_date==="2026-04-06").status="rejected";
  const result=derivePayableDays(input);
  assert.equal(result.ready,true);
  if(result.ready) {
    assert.equal(result.payable_days,29);
    assert.equal(result.absence_days,1);
    assert.deepEqual(result.absence_dates,["2026-04-06"]);
  }
});

test("rejected attendance remains unpaid even when it falls on the fixed rest day",()=>{
  const input=structuredClone(base);
  input.month_key="2026-04";
  input.now_iso="2026-05-02T12:00:00Z";
  input.rest_schedules=[{effective_from:"2026-04-01",day_of_week:5}];
  acceptedForWorkingDays(input,"2026-04-01","2026-04-30");
  input.attendance.push({work_date:"2026-04-03",status:"rejected"});
  const result=derivePayableDays(input);
  assert.equal(result.ready,true);
  if(result.ready) {
    assert.equal(result.payable_days,29);
    assert.deepEqual(result.absence_dates,["2026-04-03"]);
    assert.equal(result.paid_rest_dates.includes("2026-04-03"),false);
  }
});

test("an approved weekly-rest request and attendance on that date count once",()=>{
  const input=structuredClone(base);
  acceptedForWorkingDays(input,"2026-01-01","2026-01-31");
  input.weekly_rest_requests=[{rest_date:"2026-01-05",status:"approved"}];
  const result=derivePayableDays(input);
  assert.equal(result.ready,true);
  if(result.ready) {
    assert.equal(result.payable_days,30);
    assert.equal(result.present_dates.includes("2026-01-05"),true);
    assert.equal(result.paid_rest_dates.includes("2026-01-05"),false);
  }
});

test("a new hire month counts accepted presence plus fixed/approved rest dates",()=>{
  const input=structuredClone(base);
  input.month_key="2026-04";
  input.now_iso="2026-05-02T12:00:00Z";
  input.hired_at="2026-04-15";
  input.rest_schedules=[{effective_from:"2026-04-15",day_of_week:5}];
  input.attendance=[];
  acceptedForWorkingDays(input,"2026-04-15","2026-04-30");
  const result=derivePayableDays(input);
  assert.equal(result.ready,true);
  if(result.ready) {
    assert.equal(result.mode,"partial_hire_attendance_plus_rest");
    assert.equal(result.payable_days,16);
  }
});

test("a day under review counts in nothing and does not block the month",()=>{
  // Spec (attendance-payroll.md, 19 Dec): the day counts in nothing until Ops decides, and
  // one undecided day must not stop the rest of the month being calculated.
  const input=structuredClone(base);
  input.month_key="2026-04";
  input.now_iso="2026-05-02T12:00:00Z";
  input.rest_schedules=[{effective_from:"2026-04-01",day_of_week:5}];
  acceptedForWorkingDays(input,"2026-04-01","2026-04-30");
  input.attendance.find(x=>x.work_date==="2026-04-06").status="pending_review";
  const result=derivePayableDays(input);
  assert.equal(result.ready,true,JSON.stringify(result));
  assert.deepEqual(result.review_dates,["2026-04-06"]);
  assert.deepEqual(result.absence_dates,[]);
  assert.equal(result.payable_days,29);
});

test("a missing shift assignment blocks absence inference",()=>{
  const input=structuredClone(base);
  input.month_key="2026-04";
  input.now_iso="2026-05-02T12:00:00Z";
  input.rest_schedules=[{effective_from:"2026-04-01",day_of_week:5}];
  acceptedForWorkingDays(input,"2026-04-01","2026-04-30");
  input.shift_assignments=[];
  input.attendance=input.attendance.filter(x=>x.work_date!=="2026-04-06");
  const result=derivePayableDays(input);
  assert.equal(result.ready,false);
  if(!result.ready) assert.equal(result.reason,"SHIFT_ASSIGNMENT_GAP");
});

test("an incomplete payroll month cannot be calculated",()=>{
  const input=structuredClone(base);
  input.now_iso="2026-01-31T20:00:00Z";
  const result=derivePayableDays(input);
  assert.deepEqual(result,{ready:false,reason:"PAYROLL_PERIOD_NOT_COMPLETE",dates:[]});
});


test("a missing punch becomes an absence only after the shift window closes",()=>{
  const input=structuredClone(base);
  input.month_key="2026-04";
  input.now_iso="2026-05-03T00:00:00Z";
  input.rest_schedules=[{effective_from:"2026-04-01",day_of_week:5}];
  acceptedForWorkingDays(input,"2026-04-01","2026-04-30");
  input.attendance=input.attendance.filter(x=>x.work_date!=="2026-04-06");
  const result=derivePayableDays(input);
  assert.equal(result.ready,true);
  if(result.ready) {
    assert.equal(result.payable_days,29);
    assert.deepEqual(result.absence_dates,["2026-04-06"]);
  }
});

test("an overnight shift remains open until six hours after its next-day end",()=>{
  const input=structuredClone(base);
  input.shift_assignments=[{effective_from:"2025-01-01",effective_to:null,start_time:"22:00",end_time:"06:00"}];
  input.now_iso="2026-05-01T03:00:00Z";
  input.month_key="2026-04";
  input.rest_schedules=[{effective_from:"2026-04-01",day_of_week:5}];
  acceptedForWorkingDays(input,"2026-04-01","2026-04-30");
  input.attendance=input.attendance.filter(x=>x.work_date!=="2026-04-30");
  const result=derivePayableDays(input);
  assert.deepEqual(result,{ready:false,reason:"SHIFT_WINDOW_NOT_CLOSED",dates:["2026-04-30"]});
});

test("an approved rest day overlapping fixed rest is paid once",()=>{
  const input=structuredClone(base);
  acceptedForWorkingDays(input,"2026-01-01","2026-01-31");
  input.weekly_rest_requests=[{rest_date:"2026-01-02",status:"approved"}];
  const result=derivePayableDays(input);
  assert.equal(result.ready,true);
  if(result.ready) {
    assert.equal(result.paid_rest_dates.filter(d=>d==="2026-01-02").length,1);
  }
});


test("multiple approved rest requests in one week fail closed",()=>{
  const input=structuredClone(base);
  acceptedForWorkingDays(input,"2026-01-01","2026-01-31");
  input.attendance=input.attendance.filter(x=>!["2026-01-05","2026-01-07"].includes(x.work_date));
  input.weekly_rest_requests=[
    {rest_date:"2026-01-05",status:"approved"},
    {rest_date:"2026-01-07",status:"approved"}
  ];
  const result=derivePayableDays(input);
  assert.equal(result.ready,false);
  if(!result.ready) {
    assert.equal(result.reason,"INVALID_INPUT");
    assert.deepEqual(result.dates,["2026-01-05","2026-01-07"]);
  }
});

test("an approved alternate rest day replaces the fixed rest day in the same week",()=>{
  const input=structuredClone(base);
  acceptedForWorkingDays(input,"2026-01-01","2026-01-31");
  input.attendance=input.attendance.filter(x=>x.work_date!=="2026-01-06");
  input.weekly_rest_requests=[{rest_date:"2026-01-06",status:"approved"}];
  const result=derivePayableDays(input);
  assert.equal(result.ready,true);
  if(result.ready) {
    assert.deepEqual(result.paid_rest_dates.filter(d=>d>="2026-01-05"&&d<="2026-01-11"),["2026-01-06"]);
    assert.ok(result.absence_dates.includes("2026-01-09"));
    assert.equal(result.payable_days,29);
  }
});

test("termination date is included as the final service day and later dates are excluded",()=>{
  const input=structuredClone(base);
  input.month_key="2026-04";
  input.now_iso="2026-05-03T12:00:00Z";
  input.end_of_service_at="2026-04-15";
  input.rest_schedules=[{effective_from:"2026-04-01",day_of_week:5}];
  acceptedForWorkingDays(input,"2026-04-01","2026-04-15");
  const result=derivePayableDays(input);
  assert.equal(result.ready,true);
  if(result.ready) {
    assert.equal(result.mode,"partial_hire_attendance_plus_rest");
    assert.equal(result.payable_days,15);
    assert.equal(result.absence_days,0);
    assert.equal(result.present_dates.some(d=>d>"2026-04-15"),false);
  }
});

test("absence on the final service day is deducted, but dates after termination are not assessed",()=>{
  const input=structuredClone(base);
  input.month_key="2026-04";
  input.now_iso="2026-05-03T12:00:00Z";
  input.end_of_service_at="2026-04-15";
  input.rest_schedules=[{effective_from:"2026-04-01",day_of_week:5}];
  acceptedForWorkingDays(input,"2026-04-01","2026-04-15");
  input.attendance.find(x=>x.work_date==="2026-04-15").status="rejected";
  const result=derivePayableDays(input);
  assert.equal(result.ready,true);
  if(result.ready) {
    assert.equal(result.payable_days,14);
    assert.deepEqual(result.absence_dates,["2026-04-15"]);
  }
});

test("attendance after termination is rejected as inconsistent source data",()=>{
  const input=structuredClone(base);
  input.end_of_service_at="2026-01-20";
  input.attendance=[{work_date:"2026-01-21",status:"accepted"}];
  const result=derivePayableDays(input);
  assert.deepEqual(result,{ready:false,reason:"INVALID_INPUT",dates:["2026-01-21"]});
});

test("termination date before hire date is invalid",()=>{
  const input=structuredClone(base);
  input.end_of_service_at="2025-11-30";
  assert.deepEqual(derivePayableDays(input),{ready:false,reason:"INVALID_INPUT",dates:[]});
});


test("termination-only partial month starts at month day one for an employee hired earlier",()=>{
  const input=structuredClone(base);
  input.month_key="2026-04";
  input.now_iso="2026-05-03T12:00:00Z";
  input.end_of_service_at="2026-04-15";
  input.rest_schedules=[{effective_from:"2026-04-01",day_of_week:5}];
  acceptedForWorkingDays(input,"2026-04-01","2026-04-15");
  const result=derivePayableDays(input);
  assert.equal(result.ready,true);
  if(result.ready) assert.equal(result.payable_days,15);
});
