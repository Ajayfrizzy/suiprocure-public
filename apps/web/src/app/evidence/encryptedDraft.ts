import type {ArtifactContext,encryptArtifact} from '@suiprocure/contracts';
import type {WriteBlobStepEncoded} from '@mysten/walrus';

export type EncryptedDraft={portable?:boolean;key:string;context:ArtifactContext;artifact:Awaited<ReturnType<typeof encryptArtifact>>;encoded:WriteBlobStepEncoded};
export async function storeEncryptedDraft(draft:EncryptedDraft){
 const db=await openDrafts();
 try{await new Promise<void>((resolve,reject)=>{
   const tx=db.transaction('drafts','readwrite');
   tx.objectStore('drafts').add(draft);
   tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error);
 });}finally{db.close();}
}
export async function loadEncryptedDraft(key:string){
 const db=await openDrafts();
 try{return await new Promise<EncryptedDraft|undefined>((resolve,reject)=>{
   const request=db.transaction('drafts').objectStore('drafts').get(key);
   request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);
 });}finally{db.close();}
}
function openDrafts(){
 return new Promise<IDBDatabase>((resolve,reject)=>{
  const request=indexedDB.open('suiprocure-encrypted-evidence',1);
  request.onupgradeneeded=()=>request.result.createObjectStore('drafts',{keyPath:'key'});
  request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);
 });
}

export {protectedBlob,unpackProtectedBlob} from '@suiprocure/contracts';
