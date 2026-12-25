import { PDFDocument, registerStdFonts } from "pdfkit";
import Helvetica from "pdfkit/standard-fonts/Helvetica";
import { AMIRI_REGULAR_BASE64 } from "./amiri-font.ts";
import { drawRtlLine, measureRtlLine, type TextDoc } from "./pdf-text.ts";

// The report PDFs. Every string on the page, including the title, the column labels, the cells,
// the footers and the page numbers, is drawn through drawRtlLine, so no string can reach the PDF
// library unreordered and the space bug cannot come back through a table cell.
//
// The numbers are the ones the payroll engine already computed: this module formats them, it
// never recalculates them.

registerStdFonts(Helvetica);

export type Column={label:string;width:number};
export type ReportSpec={
 title:string;
 meta:[string,string][];
 columns:Column[];
 rows:string[][];
 note?:string;
};

const PAGE_WIDTH=595.28,PAGE_HEIGHT=841.89,MARGIN=40,PADDING=4;
const BOTTOM=PAGE_HEIGHT-MARGIN-24;
const LINE_HEIGHT=16;

function fontBytes():Uint8Array{
 const binary=atob(AMIRI_REGULAR_BASE64);
 const bytes=new Uint8Array(binary.length);
 for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);
 return bytes;
}

// Piasters are integers, so this never rounds anything: 15050 becomes 150.50 exactly.
export function formatPiasters(piasters:number):string{
 const value=Math.trunc(piasters);
 const sign=value<0?"-":"";
 const absolute=Math.abs(value);
 const major=Math.floor(absolute/100);
 const minor=absolute%100;
 return `${sign}${major}.${String(minor).padStart(2,"0")}`;
}

export function formatCount(value:number):string{
 return String(Math.trunc(value));
}

// Greedy wrap in logical order; the visual order of the words is decided when the line is drawn.
export function wrapLine(doc:TextDoc,line:string,width:number):string[]{
 const words=line.split(/\s+/).filter(Boolean);
 if(words.length===0)return [""];
 const lines:string[]=[];
 let current=words[0];
 for(const word of words.slice(1)){
  const candidate=current+" "+word;
  if(measureRtlLine(doc,candidate)<=width)current=candidate;
  else{lines.push(current);current=word;}
 }
 lines.push(current);
 return lines;
}

type Cell={lines:string[]};

function layoutRow(doc:TextDoc,row:string[],columns:Column[]):{cells:Cell[];height:number}{
 const cells=row.map((value,index)=>({lines:wrapLine(doc,value,columns[index].width-PADDING*2)}));
 const height=Math.max(...cells.map(cell=>cell.lines.length))*LINE_HEIGHT;
 return {cells,height};
}

export async function buildReportPdf(spec:ReportSpec):Promise<Uint8Array>{
 const doc=new PDFDocument({size:"A4",margin:MARGIN,bufferPages:true,autoFirstPage:true});
 const chunks:Uint8Array[]=[];
 doc.on("data",(chunk:Uint8Array)=>chunks.push(chunk));
 const finished=new Promise<void>(resolve=>doc.on("end",()=>resolve()));

 doc.registerFont("report",fontBytes()).font("report").fontSize(12).fillColor("#000000");
 const right=PAGE_WIDTH-MARGIN;
 let y=MARGIN;

 drawRtlLine(doc,spec.title,right,y);
 y+=LINE_HEIGHT+6;
 for(const [label,value] of spec.meta){
  drawRtlLine(doc,`${label}: ${value}`,right,y);
  // The 12pt line box is 21pt tall, so the meta lines are spaced by more than LINE_HEIGHT.
  y+=22;
 }
 y+=6;

 // Column right edges, first column rightmost because the page reads right to left.
 const columnRight:number[]=[];
 let edge=right;
 for(const column of spec.columns){
  columnRight.push(edge);
  edge-=column.width;
 }

 const drawTableHeader=()=>{
  doc.fontSize(10);
  spec.columns.forEach((column,index)=>{
   drawRtlLine(doc,column.label,columnRight[index]-PADDING,y);
  });
  // The rule sits under the labels, never through them.
  y+=LINE_HEIGHT+2;
  doc.moveTo(right, y).lineTo(right-spec.columns.reduce((sum,column)=>sum+column.width,0), y).lineWidth(0.7).strokeColor("#888888").stroke();
  y+=6;
  doc.fontSize(11);
 };

 drawTableHeader();

 for(const row of spec.rows){
  const {cells,height}=layoutRow(doc,row,spec.columns);
  // A row that does not fit moves whole to the next page; it is never split.
  if(y+height>BOTTOM){
   doc.addPage();
   y=MARGIN;
   drawTableHeader();
  }
  cells.forEach((cell,index)=>{
   cell.lines.forEach((line,lineIndex)=>{
    drawRtlLine(doc,line,columnRight[index]-PADDING,y+lineIndex*LINE_HEIGHT);
   });
  });
  y+=height;
 }

 if(spec.note){
  y+=10;
  drawRtlLine(doc,spec.note,right,y);
 }

 const range=doc.bufferedPageRange();
 const total=range.count;
 for(let page=0;page<total;page++){
  doc.switchToPage(range.start+page);
  const footer=`صفحة ${page+1} من ${total}`;
  drawRtlLine(doc,footer,right,PAGE_HEIGHT-MARGIN+8);
 }

 doc.end();
 await finished;
 const size=chunks.reduce((sum,chunk)=>sum+chunk.length,0);
 const out=new Uint8Array(size);
 let offset=0;
 for(const chunk of chunks){out.set(chunk,offset);offset+=chunk.length;}
 return out;
}
