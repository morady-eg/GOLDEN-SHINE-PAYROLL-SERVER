import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { after, before, test } from "node:test";
import { Miniflare } from "miniflare";
import { myPhoto, adminPhoto, MAX_PHOTO_BYTES, sniffImageType } from "../src/photos.ts";

// Employee photos: bytes in KV behind one small interface, the pointer in the database, and a 404
// that means "no photo" rather than an error.

const mf=new Miniflare({workers:[{config:{
 name:"group-e-photos",compatibilityDate:"2026-12-24",
 manifest:{mainModule:"worker.js",modules:{"worker.js":{type:"esm",contents:"export default {};"}}},
 env:{DB:{type:"d1",id:"group-e-photos",name:"group-e-photos"}}
}}]});
const db=await mf.getD1Database("DB");
// A KV stand-in with the same three calls the interface uses.
const objects=new Map();
const kv={
 async get(key){const value=objects.get(key);return value?value.slice().buffer:null;},
 async put(key,value){objects.set(key,new Uint8Array(value));},
 async delete(key){objects.delete(key);},
};
const env={DB:db,PHOTOS:kv};
const at="2026-12-25T20:00:00.000Z";
const opsUser="47000000-0000-4000-8000-000000000901",empUser="47000000-0000-4000-8000-000000000902",otherEmpUser="47000000-0000-4000-8000-000000000903";
const site="57000000-0000-4000-8000-000000000901",job="57000000-0000-4000-8000-000000000902";
const empA="27000000-0000-4000-8000-000000000901",empB="27000000-0000-4000-8000-000000000902";
const employee={userId:empUser,role:"employee",employeeId:empA,mustChangePassword:false,tokenVersion:1};
const ops={userId:opsUser,role:"ops_manager",employeeId:null,mustChangePassword:false,tokenVersion:1};

// A tiny but real PNG and JPEG header, enough for the sniffing the server does.
const png=(size=64)=>{const bytes=new Uint8Array(size);bytes.set([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a],0);return bytes;};
const jpeg=(size=64)=>{const bytes=new Uint8Array(size);bytes.set([0xff,0xd8,0xff,0xe0],0);return bytes;};
const upload=(bytes,method="POST")=>new Request("https://local.test/me/photo",{method,body:bytes});

before(async()=>{
 for(const f of (await readdir("migrations")).filter(x=>x.endsWith(".sql")).sort()){
  const src=(await readFile("migrations/"+f,"utf8")).split("\n").filter(x=>!x.trimStart().startsWith("--")&&!/^\s*PRAGMA\s+/i.test(x));
  let buf="";
  for(const line of src){if(!line.trim())continue;buf+=line+"\n";const t=/^CREATE TRIGGER\b/i.test(buf.trim());if(t?(/^END;\s*$/.test(line.trim())||(/\bBEGIN\b/.test(line.trim())&&/\bEND;\s*$/.test(line.trim()))):/;\s*$/.test(line.trim())){await db.prepare(buf.trim()).run();buf="";}}
 }
 await db.prepare("INSERT INTO sites(id,code,name,is_active) VALUES(?,?,?,1)").bind(site,"SA","Site A").run();
 await db.prepare("INSERT INTO jobs(id,code,title,is_active) VALUES(?,?,?,1)").bind(job,"J1","Job").run();
 for(const [id,code] of [[empA,"E1"],[empB,"E2"]]){
  await db.prepare("INSERT INTO employees(id,employee_code,full_name,employment_status,hired_at,site_id,job_id,created_at,updated_at) VALUES(?,?,?,'active','2026-11-01',?,?,?,?)").bind(id,code,"Name "+code,site,job,at,at).run();
 }
 for(const [id,username,role,employeeId] of [[opsUser,"ops","ops_manager",null],[empUser,"u-e1","employee",empA],[otherEmpUser,"u-e2","employee",empB]]){
  await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active,token_version,must_change_password,created_at,updated_at) VALUES(?,?,?,?,?,?,1,1,0,?,?)").bind(id,username,"x","x",role,employeeId,at,at).run();
 }
});

after(async()=>{await mf.dispose();});

test("no photo is a 404 that says so, not an error",async()=>{
 const response=await myPhoto(new Request("https://local.test/me/photo",{method:"GET"}),env,employee,"GET");
 assert.equal(response.status,404);
 const body=await response.json();
 assert.equal(body.error,"PHOTO_NOT_FOUND");
});

test("a png upload stores the bytes in kv and the pointer in the database",async()=>{
 const bytes=png();
 const response=await myPhoto(upload(bytes),env,employee,"POST");
 assert.equal(response.status,200,JSON.stringify(await response.clone().json()));
 const body=await response.json();
 assert.equal(body.content_type,"image/png");
 assert.equal(body.byte_size,bytes.length);
 assert.equal(body.key,`employee-photo/${empA}`);
 const row=await db.prepare("SELECT object_key,content_type,byte_size,sha256 FROM employee_photos WHERE employee_id=?").bind(empA).first();
 assert.equal(row.content_type,"image/png");
 assert.equal(row.byte_size,bytes.length);
 assert.match(row.sha256,/^[0-9a-f]{64}$/);
 assert.ok(objects.has(`employee-photo/${empA}`),"the bytes are in the store");
 const read=await myPhoto(new Request("https://local.test/me/photo",{method:"GET"}),env,employee,"GET");
 assert.equal(read.status,200);
 assert.equal(read.headers.get("content-type"),"image/png");
 assert.deepEqual(new Uint8Array(await read.arrayBuffer()),bytes);
});

test("replacing overwrites the same object instead of accumulating",async()=>{
 const first=jpeg(80);
 const response=await myPhoto(upload(first),env,employee,"POST");
 assert.equal(response.status,200);
 const rows=await db.prepare("SELECT COUNT(*) AS n FROM employee_photos WHERE employee_id=?").bind(empA).first();
 assert.equal(rows.n,1,"one row per employee");
 assert.equal(objects.size,1,"one object per employee");
 const row=await db.prepare("SELECT content_type,byte_size FROM employee_photos WHERE employee_id=?").bind(empA).first();
 assert.equal(row.content_type,"image/jpeg");
 assert.equal(row.byte_size,80);
});

test("the bytes decide the type: a header that lies is refused",async()=>{
 const notAnImage=new TextEncoder().encode("this is not an image at all");
 const response=await myPhoto(new Request("https://local.test/me/photo",{method:"POST",headers:{"content-type":"image/png"},body:notAnImage}),env,employee,"POST");
 assert.equal(response.status,415);
 const body=await response.json();
 assert.equal(body.error,"UNSUPPORTED_IMAGE_TYPE");
 assert.deepEqual(body.allowed,["image/jpeg","image/png","image/webp"]);
 const row=await db.prepare("SELECT content_type FROM employee_photos WHERE employee_id=?").bind(empA).first();
 assert.equal(row.content_type,"image/jpeg","the earlier photo is untouched");
});

test("an image over the size cap is refused before it is stored",async()=>{
 const tooBig=new Uint8Array(MAX_PHOTO_BYTES+1);
 tooBig.set([0xff,0xd8,0xff,0xe0],0);
 const response=await myPhoto(upload(tooBig),env,employee,"POST");
 assert.equal(response.status,413);
 assert.equal((await response.json()).error,"PHOTO_TOO_LARGE");
 const row=await db.prepare("SELECT byte_size FROM employee_photos WHERE employee_id=?").bind(empA).first();
 assert.equal(row.byte_size,80,"the stored photo did not change");
});

test("deleting removes the object and the pointer",async()=>{
 const response=await myPhoto(new Request("https://local.test/me/photo",{method:"DELETE"}),env,employee,"DELETE");
 assert.equal(response.status,200);
 assert.equal(objects.size,0);
 const row=await db.prepare("SELECT COUNT(*) AS n FROM employee_photos WHERE employee_id=?").bind(empA).first();
 assert.equal(row.n,0);
 const again=await myPhoto(new Request("https://local.test/me/photo",{method:"DELETE"}),env,employee,"DELETE");
 assert.equal(again.status,404);
});

test("ops sets another employee's photo, and an employee cannot",async()=>{
 const bytes=png(100);
 const denied=await adminPhoto(upload(bytes),env,employee,empB);
 assert.equal(denied.status,403);
 const allowed=await adminPhoto(upload(bytes),env,ops,empB);
 assert.equal(allowed.status,200,JSON.stringify(await allowed.clone().json()));
 const row=await db.prepare("SELECT updated_by_user_id FROM employee_photos WHERE employee_id=?").bind(empB).first();
 assert.equal(row.updated_by_user_id,opsUser);
 const missing=await adminPhoto(upload(bytes),env,ops,"27000000-0000-4000-8000-000000000999");
 assert.equal(missing.status,404);
});

test("the type is sniffed from the bytes",()=>{
 assert.equal(sniffImageType(png()),"image/png");
 assert.equal(sniffImageType(jpeg()),"image/jpeg");
 const webp=new Uint8Array(32);webp.set([0x52,0x49,0x46,0x46],0);webp.set([0x57,0x45,0x42,0x50],8);
 assert.equal(sniffImageType(webp),"image/webp");
 assert.equal(sniffImageType(new Uint8Array([1,2,3])),null);
});
