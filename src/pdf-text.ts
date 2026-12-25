import bidiFactory from "bidi-js";

const bidi=bidiFactory();

// One place that turns a logical string into what a PDF draws.
//
// pdfkit shapes a right-to-left word correctly but reorders the words of a line itself, and it
// drops the space at some of those boundaries (proven on the Workers runtime: the PDF's own
// word positions show "الحضورتقرير" as one token). So this module does the reordering once,
// and the drawing helper below places one word at a time, right to left, so nothing is left
// for the PDF library to reorder.
//
// Words are reordered, never characters, and the whitespace between them stays where it was,
// so the output has the same characters as the input.

export type Run={rtl:boolean;words:string[]};

type Analysis={leading:string;words:{text:string;rtl:boolean}[];between:string[];trailing:string};

function analyse(line:string):Analysis{
 const {levels}=bidi.getEmbeddingLevels(line,"rtl");
 const tokens=line.match(/\s+|\S+/g)||[];
 let leading="";
 const words:{text:string;rtl:boolean}[]=[];
 const between:string[]=[];
 let pending="";
 let offset=0;
 for(const token of tokens){
  if(/^\s+$/.test(token)){
   if(words.length===0)leading+=token;else pending+=token;
  }else{
   if(words.length>0){between.push(pending);pending="";}
   words.push({text:token,rtl:levels[offset]%2===1});
  }
  offset+=token.length;
 }
 return {leading,words,between,trailing:pending};
}

// The words of the line in the order they are drawn, with their direction.
export function visualRuns(line:string):Run[]{
 if(!line)return [];
 const {words}=analyse(line);
 if(words.length===0)return [];
 const groups:Run[]=[];
 for(const word of words){
  const last=groups[groups.length-1];
  if(last&&last.rtl===word.rtl)last.words.push(word.text);
  else groups.push({rtl:word.rtl,words:[word.text]});
 }
 return groups.reverse().map(group=>group.rtl?{rtl:true,words:group.words.slice().reverse()}:group);
}

// The same order as one string, for tests and for anything that draws a line itself.
export function toVisual(line:string):string{
 if(!line)return "";
 const {leading,words,between,trailing}=analyse(line);
 if(words.length===0)return line;
 const groups:Run[]=[];
 for(const word of words){
  const last=groups[groups.length-1];
  if(last&&last.rtl===word.rtl)last.words.push(word.text);
  else groups.push({rtl:word.rtl,words:[word.text]});
 }
 const visual=groups.reverse().flatMap(group=>group.rtl?group.words.slice().reverse():group.words);
 let out=leading+visual[0];
 for(let i=1;i<visual.length;i++)out+=(between[i-1]??" ")+visual[i];
 return out+trailing;
}

export interface TextDoc{
 widthOfString(text:string):number;
 text(text:string,x:number,y:number,options?:{lineBreak?:boolean}):unknown;
}

// Draw one line right to left, one word at a time, ending at `right`. Returns the width used.
export function drawRtlLine(doc:TextDoc,line:string,right:number,y:number):number{
 const runs=visualRuns(line);
 if(runs.length===0)return 0;
 const space=doc.widthOfString(" ");
 let cursor=right;
 for(const run of runs){
  const widths=run.words.map(word=>doc.widthOfString(word));
  const total=widths.reduce((sum,width)=>sum+width,0)+space*(run.words.length-1);
  if(run.rtl){
   let x=cursor;
   for(let i=0;i<run.words.length;i++){
    x-=widths[i];
    doc.text(run.words[i],x,y,{lineBreak:false});
    x-=space;
   }
  }else{
   let x=cursor-total;
   for(let i=0;i<run.words.length;i++){
    doc.text(run.words[i],x,y,{lineBreak:false});
    x+=widths[i]+space;
   }
  }
  cursor-=total+space;
 }
 // The last run left one trailing space behind it; the width used does not include it.
 return right-cursor-space;
}

// The width a line will take when it is drawn, in points.
export function measureRtlLine(doc:TextDoc,line:string):number{
 const words=line.split(/\s+/).filter(Boolean);
 if(words.length===0)return 0;
 const space=doc.widthOfString(" ");
 return words.reduce((sum,word)=>sum+doc.widthOfString(word),0)+space*(words.length-1);
}
