// One small interface for the photo bytes. The KV implementation is the only one; if the object
// store ever changes, this file is the whole change. The content type and the size live on the
// employee_photos row, so the storage only carries bytes.

export interface PhotoStorage {
 put(key:string,bytes:Uint8Array):Promise<void>;
 get(key:string):Promise<Uint8Array|null>;
 delete(key:string):Promise<void>;
}

export type KvLike={
 get(key:string,type:"arrayBuffer"):Promise<ArrayBuffer|null>;
 put(key:string,value:Uint8Array):Promise<void>;
 delete(key:string):Promise<void>;
};

export function kvPhotoStorage(kv:KvLike):PhotoStorage{
 return {
  async put(key,bytes){await kv.put(key,bytes);},
  async get(key){
   const buffer=await kv.get(key,"arrayBuffer");
   return buffer?new Uint8Array(buffer):null;
  },
  async delete(key){await kv.delete(key);},
 };
}
