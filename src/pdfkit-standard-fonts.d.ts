// pdfkit ships no types of its own, and the parts this server uses are small: the document, the
// calls it draws with, and the standard-font registration it needs on the Workers runtime.
declare module "pdfkit" {
 export class PDFDocument {
  constructor(options?:{size?:string|number[];margin?:number;bufferPages?:boolean;autoFirstPage?:boolean});
  registerFont(name:string,src:Uint8Array):this;
  font(name:string):this;
  fontSize(size:number):this;
  fillColor(color:string):this;
  strokeColor(color:string):this;
  lineWidth(width:number):this;
  text(text:string,x?:number,y?:number,options?:{lineBreak?:boolean}):this;
  addPage():this;
  moveTo(x:number,y:number):this;
  lineTo(x:number,y:number):this;
  stroke():this;
  switchToPage(page:number):this;
  bufferedPageRange():{start:number;count:number};
  widthOfString(text:string):number;
  on(event:"data",listener:(chunk:Uint8Array)=>void):this;
  on(event:"end",listener:()=>void):this;
  end():void;
 }
 export function registerStdFonts(fonts:unknown):void;
}

declare module "pdfkit/standard-fonts/Helvetica" {
 const Helvetica: unknown;
 export default Helvetica;
}
