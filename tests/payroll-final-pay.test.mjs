import test from "node:test";
import assert from "node:assert/strict";
import { calculateFinalPay } from "../src/payroll-final-pay.ts";

test("allocates deductions in penalty, lateness, expense priority and reports uncollected", () => {
 const result=calculateFinalPay({
  base_pay_piasters:10000,monthly_salary_piasters:10000,
  earnings:[{id:"bonus-1",earning_type:"bonus",amount_piasters:500,source_id:"b1"}],
  deductions:[
   {id:"expense-1",category:"expense",amount_piasters:7000,source_type:"expense",source_id:"e1"},
   {id:"late-1",category:"lateness",amount_piasters:2000,source_type:"attendance",source_id:"l1"},
   {id:"penalty-1",category:"penalty",amount_piasters:4000,source_type:"penalty",source_id:"p1"},
  ],
 });
 assert.equal(result.gross_entitlement_piasters,"10500");
 assert.equal(result.deductions_withheld_piasters,"10000");
 assert.equal(result.deductions_uncollected_piasters,"3000");
 assert.equal(result.net_pay_piasters,"500");
 assert.deepEqual(result.deductions.map(x=>[x.category,x.deducted_piasters,x.uncollected_piasters]),[
  ["penalty","4000","0"],["lateness","2000","0"],["expense","4000","3000"],
 ]);
 assert.equal(result.uncollected_policy,"informational_only_no_debt_no_carry_forward");
});

test("never makes net pay negative when deductions exceed earned entitlement", () => {
 const result=calculateFinalPay({
  base_pay_piasters:2500,monthly_salary_piasters:10000,earnings:[],
  deductions:[{id:"p",category:"penalty",amount_piasters:9000,source_type:"penalty",source_id:"p"}],
 });
 assert.equal(result.net_pay_piasters,"0");
 assert.equal(result.deductions_withheld_piasters,"2500");
 assert.equal(result.deductions_uncollected_piasters,"6500");
});

test("allows partial-month earned pay and applies earnings before deductions", () => {
 const result=calculateFinalPay({
  base_pay_piasters:3000,monthly_salary_piasters:10000,
  earnings:[{id:"app",earning_type:"extra_shift",amount_piasters:1000,source_id:"x"}],
  deductions:[{id:"expense",category:"expense",amount_piasters:4500,source_type:"expense",source_id:"e"}],
 });
 assert.equal(result.gross_entitlement_piasters,"4000");
 assert.equal(result.deduction_limit_piasters,"10000");
 assert.equal(result.deductions[0].deducted_piasters,"4000");
 assert.equal(result.deductions[0].uncollected_piasters,"500");
 assert.equal(result.deductions_withheld_piasters,"4000");
 assert.equal(result.net_pay_piasters,"0");
 assert.ok(BigInt(result.deductions_withheld_piasters)<=BigInt(result.gross_entitlement_piasters));
 assert.ok(BigInt(result.deductions_withheld_piasters)<=BigInt(result.monthly_salary_piasters));
});

test("rejects unsafe numeric values and duplicate source ids", () => {
 assert.throws(()=>calculateFinalPay({base_pay_piasters:Number.MAX_SAFE_INTEGER+1,monthly_salary_piasters:Number.MAX_SAFE_INTEGER+1,earnings:[],deductions:[]}),/INVALID_MONEY_AMOUNT/);
 assert.throws(()=>calculateFinalPay({base_pay_piasters:1,monthly_salary_piasters:1,earnings:[
  {id:"x",earning_type:"bonus",amount_piasters:1,source_id:"1"},
  {id:"x",earning_type:"bonus",amount_piasters:1,source_id:"2"},
 ],deductions:[]}),/DUPLICATE_FINAL_PAY_SOURCE/);
});

test("rejects duplicate source references even when row ids differ", () => {
 assert.throws(()=>calculateFinalPay({base_pay_piasters:100,monthly_salary_piasters:100,earnings:[
  {id:"bonus-a",earning_type:"bonus",amount_piasters:10,source_id:"same-bonus"},
  {id:"bonus-b",earning_type:"bonus",amount_piasters:10,source_id:"same-bonus"},
 ],deductions:[]}),/DUPLICATE_FINAL_PAY_SOURCE/);
 assert.throws(()=>calculateFinalPay({base_pay_piasters:100,monthly_salary_piasters:100,earnings:[],deductions:[
  {id:"expense-a",category:"expense",amount_piasters:10,source_type:"expense",source_id:"same-expense"},
  {id:"expense-b",category:"expense",amount_piasters:10,source_type:"expense",source_id:"same-expense"},
 ]}),/DUPLICATE_FINAL_PAY_SOURCE/);
});
test("rejects unknown earning and deduction categories", () => {
 assert.throws(()=>calculateFinalPay({base_pay_piasters:100,monthly_salary_piasters:100,earnings:[
  {id:"bad",earning_type:"other",amount_piasters:1,source_id:"x"},
 ],deductions:[]}),/INVALID_FINAL_PAY_SOURCE_TYPE/);
});
