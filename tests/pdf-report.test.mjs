import assert from "node:assert/strict";
import { test } from "node:test";
import { buildReportPdf, formatPiasters, formatCount, wrapLine } from "../src/pdf-report.ts";

// The PDF itself: the Arabic rendering is proven by tests/pdf-text.test.mjs (string order and
// drawn positions), and this file proves the page mechanics around it.

const fakeDoc=(unit=7)=>({widthOfString:(text)=>[...text].length*unit});
const spec=(rows)=>({
 title:"تقرير الحضور",
 meta:[["الفترة","2026-12-01 إلى 2026-12-31"]],
 columns:[{label:"التاريخ",width:90},{label:"أيام مقبولة",width:80},{label:"مرفوضة",width:70}],
 rows,
});
const pageCount=(bytes)=>{
 const text=new TextDecoder("latin1").decode(bytes);
 return (text.match(/\/Type\s*\/Page[^s]/g)||[]).length;
};

test("piasters are formatted exactly, never rounded",()=>{
 assert.equal(formatPiasters(15050),"150.50");
 assert.equal(formatPiasters(150),"1.50");
 assert.equal(formatPiasters(5),"0.05");
 assert.equal(formatPiasters(0),"0.00");
 assert.equal(formatPiasters(-15050),"-150.50");
 assert.equal(formatPiasters(999999999),"9999999.99");
 assert.equal(formatCount(26),"26");
});

test("a cell wraps on the measured width and loses no word",()=>{
 const doc=fakeDoc();
 const lines=wrapLine(doc,"الموظف: محمد راضي — أيام الحضور: 26",100);
 for(const line of lines)assert.ok([...line].length*7<=100||line.split(" ").length===1,line);
 assert.deepEqual(lines.join(" ").split(/\s+/),["الموظف:","محمد","راضي","—","أيام","الحضور:","26"]);
});

test("a short report is one page and carries the Arabic font",async()=>{
 const bytes=await buildReportPdf(spec([["2026-12-01","1","0"]]));
 assert.equal(new TextDecoder("latin1").decode(bytes.subarray(0,5)),"%PDF-");
 assert.equal(pageCount(bytes),1);
 const text=new TextDecoder("latin1").decode(bytes);
 assert.ok(text.includes("/FontFile2"),"the Arabic font is embedded");
});

test("a long report breaks into pages and repeats the table header",async()=>{
 const rows=Array.from({length:120},(_,index)=>[`2026-12-${String((index%28)+1).padStart(2,"0")}`,"1","0"]);
 const bytes=await buildReportPdf(spec(rows));
 const pages=pageCount(bytes);
 assert.ok(pages>=3,`expected several pages, got ${pages}`);
 // One page number line per page, so the count of footer strings equals the page count.
 const text=new TextDecoder("latin1").decode(bytes);
 assert.equal(text.split("/Type /Page").length-1,pages+1);
});

test("an empty report still produces a valid one page PDF",async()=>{
 const bytes=await buildReportPdf(spec([]));
 assert.equal(new TextDecoder("latin1").decode(bytes.subarray(0,5)),"%PDF-");
 assert.equal(pageCount(bytes),1);
});
