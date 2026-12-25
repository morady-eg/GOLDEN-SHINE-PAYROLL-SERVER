import test from "node:test";
import assert from "node:assert/strict";
import { validMonthFilter } from "../src/month-filter.ts";

test("deduction month filter accepts valid YYYY-MM values",()=>{
  assert.equal(validMonthFilter("2026-12"),true);
  assert.equal(validMonthFilter("2000-01"),true);
});

test("deduction month filter rejects malformed and out-of-range months",()=>{
  for(const value of ["2026-00","2026-13","2026-1","26-12","2026-12x",""]) {
    assert.equal(validMonthFilter(value),false,value);
  }
});
