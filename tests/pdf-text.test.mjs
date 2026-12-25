import assert from "node:assert/strict";
import { test } from "node:test";
import { toVisual, drawRtlLine } from "../src/pdf-text.ts";

const LINES=[
 "تقرير الحضور الشهري - شركة جولدن شاين",
 "الموظف: محمد راضي — أيام الحضور: 26",
 "الفترة: 2026-12-01 إلى 2026-12-31",
 "الخصومات: 150 جنيه",
 "Name: Mohamed Rady — الخصومات 150 جنيه",
];

// The reordering is proven here, on strings, so the PDF does not need eyes on it to be trusted.
test("a pure Arabic line is laid out right to left",()=>{
 assert.equal(toVisual(LINES[0]),"شاين جولدن شركة - الشهري الحضور تقرير");
});
test("a number at the end of an Arabic line moves to the left",()=>{
 assert.equal(toVisual(LINES[1]),"26 الحضور: أيام — راضي محمد الموظف:");
});
test("a date range keeps its hyphens and reads start to end",()=>{
 assert.equal(toVisual(LINES[2]),"2026-12-31 إلى 2026-12-01 الفترة:");
});
test("an amount keeps the currency on its right side",()=>{
 assert.equal(toVisual(LINES[3]),"جنيه 150 الخصومات:");
});
test("a Latin run keeps its own order inside an Arabic line",()=>{
 assert.equal(toVisual(LINES[4]),"جنيه 150 الخصومات — Name: Mohamed Rady");
});
test("every line keeps exactly the characters it came in with",()=>{
 for(const line of LINES){
  const out=toVisual(line);
  assert.equal(out.length,line.length,line);
  assert.deepEqual([...out].sort(),[...line].sort(),line);
 }
});
test("a space is never dropped at the boundary between two words of the same direction",()=>{
 // The hyphen between two Arabic words must stay clear of the word after it.
 const first=toVisual(LINES[0]);
 // In visual order the hyphen sits to the left of شركة, so it is شركة then a space then -.
 assert.ok(first.includes("شركة -"),first);
 assert.ok(!first.includes("شركة-"),first);
 // The space after a colon, and after an em dash, must survive.
 const second=toVisual(LINES[1]);
 assert.ok(!second.includes("محمد:"),second);
 assert.ok(!second.includes(":محمد"),second);
 assert.ok(second.includes("محمد الموظف"),second);
 assert.ok(!second.includes("—أيام"),second);
 assert.ok(!second.includes("أيام—"),second);
});
test("empty and Latin-only lines pass through",()=>{
 assert.equal(toVisual(""),"");
 assert.equal(toVisual("Employee report"),"Employee report");
});

// The drawing helper is where the PDF used to lose spaces, so it is proven on positions:
// every gap is exactly one space wide, and the first word drawn is the rightmost one.
const fakeDoc=(unit=10)=>({
 drawn:[],
 widthOfString(text){return [...text].length*unit;},
 text(t,x,y,options){this.drawn.push({t,x,y,lineBreak:options?.lineBreak});},
});

test("words are drawn right to left with one space between each of them",()=>{
 const doc=fakeDoc();
 drawRtlLine(doc,"الموظف: محمد راضي — أيام الحضور: 26",500,100);
 assert.equal(doc.drawn[0].t,"26");
 assert.equal(doc.drawn[doc.drawn.length-1].t,"الموظف:");
 const xs=doc.drawn.map(d=>d.x);
 const widthOf=(d)=>[...d.t].length*10;
 // Neighbouring words are exactly one space (10pt here) apart, whichever way each is laid out.
 for(let i=1;i<doc.drawn.length;i++){
  const previousStart=xs[i-1],previousEnd=previousStart+widthOf(doc.drawn[i-1]);
  const start=xs[i],end=start+widthOf(doc.drawn[i]);
  const gap=Math.max(start,previousStart)-Math.min(end,previousEnd);
  assert.equal(gap,10,`gap between ${doc.drawn[i-1].t} and ${doc.drawn[i].t}`);
 }
 assert.ok(doc.drawn.every(d=>d.lineBreak===false));
 assert.equal(xs[0],500-[...doc.drawn[0].t].length*10);
});

test("a Latin phrase inside an Arabic line keeps its own word order",()=>{
 const doc=fakeDoc();
 drawRtlLine(doc,"Name: Mohamed Rady — الخصومات 150 جنيه",500,100);
 const latin=doc.drawn.filter(d=>/^[A-Za-z]/.test(d.t)).map(d=>d.t);
 assert.deepEqual(latin,["Name:","Mohamed","Rady"]);
 assert.ok(doc.drawn[0].t==="جنيه");
});

test("the drawn width is the sum of the words and the spaces",()=>{
 const doc=fakeDoc();
 const line="الخصومات: 150 جنيه";
 const width=drawRtlLine(doc,line,500,100);
 const words=line.split(/\s+/);
 const expected=words.reduce((n,w)=>n+[...w].length*10,0)+(words.length-1)*10;
 assert.equal(width,expected);
});
