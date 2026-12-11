'use client';
import {useEffect,useState} from 'react';
import {storeEncryptedDraft,loadEncryptedDraft,protectedBlob} from './encryptedDraft';
import {manifestDigest,evidenceHash} from '@suiprocure/contracts';
import {getWallets} from '@wallet-standard/app';
import {newOrganizationId} from '../organizationId';

type Storage={rootHash:string;size:number;ciphertextDigest:string;health:string;checkedAt:string|null;blobId:string;objectId:string|null;certifiedAt:string|null;endEpoch:number|null;registerId:string;certifyId:string|null};
type Upload={rootId:string|null;revision:number;previousDigest:string|null;versions?:{id:string;version:number;portable:boolean;openRequests:{actor:string;occurredAt:string}[];registration:{id:string;state:string}|null}[];storage?:Storage;id:string;awardId:string;category:string;state:string;policyObject:string|null;operationId:string;creator:string};
export type Shared={id:string;version:number;category:string;manifestDigest:string;document:string;organization:string;agreement:string;wallet:string;
 nonce:string;expiresAt:string;profile?:string;servers:string[];manifest:{packageId:string;agreementId:string;agreementVersion:number;eventId:string;policy:string;
 protectedBlobDigest:string;artifacts:{artifactId:string;walrusBlobId:string;walrusBlobObjectId:string;plaintextDigest:string;ciphertextDigest:string}[]}};
async function post(path:string,data:object){
 const response=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
 if(!response.ok)throw Error(response.status===503?'The Testnet evidence policy is unavailable.':'The document operation could not be completed.');
 return response.json();
}
export function DocumentPreparation({base}:{base:string}){
 const [shared,setShared]=useState<Shared[]>([]);
 const [recipient,setRecipient]=useState(''),[organization,setOrganization]=useState(''),[expiry,setExpiry]=useState('');
 const [category,setCategory]=useState('COMMERCIAL_DOCUMENT'),[file,setFile]=useState<File>();
 const [busy,setBusy]=useState(false),[status,setStatus]=useState(''),[uploads,setUploads]=useState<Upload[]>([]);
 useEffect(()=>{
  let active=true;
  const load=()=>post(base+'/uploads',{}).then(rows=>{if(active)setUploads(rows);}).catch(()=>{if(active)setStatus('Document operations unavailable.');});
  const refresh=()=>{void load();void post(base+'/shared',{}).then(rows=>{if(active)setShared(rows);}).catch(()=>{if(active)setShared([]);});};
  refresh();const timer=setInterval(refresh,15000);
  return ()=>{active=false;clearInterval(timer);};
 },[base]);
 async function prepare(){
  if(!file||busy)return;
  setBusy(true);
  try{
   const cacheKey='evidence-draft:'+base;
   const previous=sessionStorage.getItem(cacheKey);
   const id=previous??newOrganizationId();sessionStorage.setItem(cacheKey,id);
   await post(base+'/prepare-document',{id,category});
   setUploads(await post(base+'/uploads',{}));sessionStorage.removeItem(cacheKey);
   setStatus('Document policy prepared. Review it in your wallet.');
  }catch(e){setStatus(e instanceof Error?e.message:'Preparation failed.');}finally{setBusy(false);}
 }
 async function encrypt(upload:Upload){
  setBusy(true);
  try{
   const key=base+'/'+upload.id+'/1';
   const saved=await loadEncryptedDraft(key);
   if(saved){setStatus('Encrypted draft recovered from this browser.');return;}
   if(!file||!upload.policyObject)throw Error('Choose a file for this document.');
   const config=await post(base+'/encryption-config',{id:upload.id});
   const {evidenceStorage}=await import('./storage');
   const client=evidenceStorage(config.packageId,config.servers,config.profile);
   setStatus('Encrypting the document and protecting its key…');
   const context={packageId:config.packageId,agreementId:upload.awardId,agreementVersion:1,eventId:newOrganizationId(),artifactId:'A1',policyDigest:config.policyDigest};
   const prepared=await client.prepare(new Uint8Array(await file.arrayBuffer()),context,upload.policyObject,upload.revision,config.legacyFirstEncryption===true);
   await storeEncryptedDraft({portable:true,key,context,artifact:prepared.artifact,encoded:prepared.encoded});
   setStatus('Encrypted draft saved on this device. Storage certification is pending.');
  }catch(e){setStatus(e instanceof Error?e.message:'Encryption unavailable.');}finally{setBusy(false);}
 }
 async function sign(upload:Upload,operationId=upload.operationId){
  setBusy(true);
  try{
   const wallet=getWallets().get().find(w=>w.accounts.some(a=>a.address===upload.creator&&a.chains.includes('sui:testnet'))&&'sui:signAndExecuteTransaction' in w.features);
   const account=wallet?.accounts.find(a=>a.address===upload.creator&&a.chains.includes('sui:testnet'));
   if(!wallet||!account)throw Error('Connect the wallet used to prepare this document.');
   const record=(body:object)=>post('/v1/auth/operations/'+operationId,body);
   const released=await record({release:true});
   const feature=wallet.features['sui:signAndExecuteTransaction'] as {signAndExecuteTransaction(input:object):Promise<{digest:string}>};
   const result=await feature.signAndExecuteTransaction({account,chain:'sui:testnet',transaction:{toJSON:async()=>released.transaction}});
   await record({digest:result.digest});setStatus('Waiting for the document policy checkpoint.');
  }catch{setStatus('Check the connected wallet and operation history. Submission may be pending.');}
  finally{setBusy(false);setUploads(await post(base+'/uploads',{}).catch(()=>uploads));}
 }
 async function store(upload:Upload){
  setBusy(true);
  try{
   const saved=await loadEncryptedDraft(base+'/'+upload.id+'/1');
   if(!saved)throw Error('The encrypted draft is unavailable in this browser. Existing purchases can still be reconciled in operation history.');
   const document=upload.policyObject;
   if(!document||saved.context.agreementId!==upload.awardId)throw Error('Saved document binding unavailable.');
   const config=await post(base+'/encryption-config',{id:upload.id,purpose:'resume'});
   const {evidenceStorage}=await import('./storage');
   const client=evidenceStorage(config.packageId,config.servers,config.profile);
   const {bytes,encoded}=await client.verifySavedDraft(saved,document,upload.revision,config.policyDigest);
   const registered=upload.storage;
   if(registered&&(registered.blobId!==encoded.blobId||registered.rootHash!==encoded.rootHash||
     registered.size!==encoded.unencodedSize||registered.ciphertextDigest!==saved.artifact.ciphertextDigest))
     throw Error('Saved evidence differs from the recorded purchase.');
   let prepared;
   if(!upload.storage?.objectId){
    prepared=await post(base+'/purchase',{id:upload.id,blobId:encoded.blobId,rootHash:encoded.rootHash,
      size:encoded.unencodedSize,epochs:14,ciphertextDigest:saved.artifact.ciphertextDigest});
   }else{
    setStatus('Uploading encrypted bytes to the registered storage object…');
    const receipt=await client.uploadRegistered(bytes,upload.storage.blobId,upload.storage.objectId);
    prepared=await post(base+'/certify',{id:upload.id,certificate:receipt.certificate});
   }
   if(prepared.state==='UNSIGNED')await sign(upload,prepared.operationId);
   else setStatus('Existing operation: '+prepared.state.replaceAll('_',' ').toLowerCase()+'. Check operation history.');
  }catch(error){setStatus(error instanceof Error?error.message:'Storage unavailable.');}
  finally{setBusy(false);setUploads(await post(base+'/uploads',{}).catch(()=>uploads));}
 }
 const [preview,setPreview]=useState<{url:string;text:string|null;id:string}>();
 useEffect(()=>()=>{if(preview)URL.revokeObjectURL(preview.url);},[preview]);
 async function retrieve(upload:Upload){
  setBusy(true);setPreview(undefined);
  try{
   const saved=await loadEncryptedDraft(base+'/'+upload.id+'/1');
   if(!saved)throw Error('The protected key envelope is unavailable on this device.');
   if(!upload.policyObject||!upload.storage?.objectId||saved.encoded.blobId!==upload.storage.blobId)
     throw Error('Matching document policy and certified storage are required.');
   const config=await post(base+'/encryption-config',{id:upload.id,purpose:'read'});
   const reader=config.reader;
   if(!reader)throw Error('Your current membership does not authorize document retrieval.');
   const wallet=getWallets().get().find(w=>'sui:signPersonalMessage' in w.features&&w.accounts.some(a=>a.address===reader.wallet&&a.chains.includes('sui:testnet')));
   const account=wallet?.accounts.find(a=>a.address===reader.wallet&&a.chains.includes('sui:testnet'));
   if(!wallet||!account)throw Error('Connect the wallet associated with your membership.');
   const feature=wallet.features['sui:signPersonalMessage'] as {signPersonalMessage(input:object):Promise<{signature:string}>};
   const {evidenceStorage}=await import('./storage');
   const client=evidenceStorage(config.packageId,config.servers,config.profile);
   const approval=await client.authorizeRead(saved.context,upload.policyObject,upload.revision,reader.agreement,reader.organization,
     reader.nonce,reader.wallet,async message=>(await feature.signPersonalMessage({message,account})).signature);
   const bytes=saved.portable?await client.readPortable(upload.storage.blobId,upload.storage.objectId,saved.context,{...saved.artifact,protectedBlobDigest:await evidenceHash(protectedBlob(saved.artifact))},approval.sessionKey,approval.approvalTransaction):await client.read(upload.storage.blobId,upload.storage.objectId,saved.artifact,saved.context,approval.sessionKey,approval.approvalTransaction);
   let text:string|null=null;
   try{const sample=new TextDecoder('utf-8',{fatal:true}).decode(bytes.slice(0,4096));if(!sample.includes(String.fromCharCode(0)))text=sample;}catch{}
   const url=URL.createObjectURL(new Blob([new Uint8Array(bytes)],{type:'application/octet-stream'}));
   bytes.fill(0);setPreview({id:upload.id,url,text});setStatus('Integrity verified. The decrypted document is available locally.');
  }catch(error){setStatus(error instanceof Error?error.message:'Retrieval failed. Check your document permission and storage availability.');}
  finally{setBusy(false);}
 }
 async function openShared(row:Shared){
  setBusy(true);setPreview(undefined);
  try{
   await post(base+'/open-shared',{versionId:row.id});
   const m=row.manifest,a=m.artifacts[0];
   if(!a||await manifestDigest(m)!==row.manifestDigest)throw Error('Signed manifest integrity check failed.');
   const context={packageId:m.packageId,agreementId:m.agreementId,agreementVersion:m.agreementVersion,eventId:m.eventId,artifactId:a.artifactId,policyDigest:m.policy};
   const wallet=getWallets().get().find(w=>'sui:signPersonalMessage' in w.features&&w.accounts.some(a=>a.address===row.wallet&&a.chains.includes('sui:testnet')));
   const account=wallet?.accounts.find(a=>a.address===row.wallet&&a.chains.includes('sui:testnet'));
   if(!wallet||!account)throw Error('Connect the wallet that received this document.');
   const feature=wallet.features['sui:signPersonalMessage'] as {signPersonalMessage(input:object):Promise<{signature:string}>};
   const {evidenceStorage}=await import('./storage');
   const client=evidenceStorage(context.packageId,row.servers,row.profile);
   const session=await client.authorizeRead(context,row.document,row.version,row.agreement,row.organization,row.nonce,row.wallet,
     async message=>(await feature.signPersonalMessage({message,account})).signature);
   const bytes=await client.readPortable(a.walrusBlobId,a.walrusBlobObjectId,context,{...a,protectedBlobDigest:m.protectedBlobDigest},
     session.sessionKey,session.approvalTransaction);
   let text:string|null=null;
   try{const sample=new TextDecoder('utf-8',{fatal:true}).decode(bytes.slice(0,4096));if(!sample.includes(String.fromCharCode(0)))text=sample;}catch{}
   const url=URL.createObjectURL(new Blob([new Uint8Array(bytes)],{type:'application/octet-stream'}));
   bytes.fill(0);setPreview({id:row.id,text,url});setStatus('Document integrity verified.');
  }catch(e){setStatus(e instanceof Error?e.message:'Unable to open the protected document.');}finally{setBusy(false);}
 }
 async function permission(upload:Upload,versionId:string,revoke:boolean){
  setBusy(true);
  try{
   const op=await post(base+'/permission',{versionId,organization,wallet:recipient,revoke,expiresAt:revoke?new Date().toISOString():new Date(expiry).toISOString()});
   if(op.state==='UNSIGNED')await sign(upload,op.operationId);else setStatus('Access operation · '+op.state.toLowerCase());
  }catch{setStatus('Check the recipient membership, expiry and current document version.');}finally{setBusy(false);}
 }
 async function attest(upload:Upload){
  setBusy(true);
  try{
   const saved=await loadEncryptedDraft(base+'/'+upload.id+'/1');
   const storage=upload.storage;
   if(!saved||!storage?.certifiedAt||!storage.objectId||storage.blobId!==saved.encoded.blobId)throw Error('Matching encrypted draft and certification required.');
   const manifest={schema:'suiprocure.evidence.v1',network:'sui:testnet',agreementId:upload.awardId,
     agreementVersion:saved.context.agreementVersion,eventId:saved.context.eventId,packageId:saved.context.packageId,
     previousManifestDigest:upload.previousDigest,category:upload.category,policy:saved.context.policyDigest,
     ...(saved.portable?{protectedBlobDigest:await evidenceHash(protectedBlob(saved.artifact))}:{}),
     artifacts:[{artifactId:saved.context.artifactId,plaintextDigest:saved.artifact.plaintextDigest,ciphertextDigest:saved.artifact.ciphertextDigest,
       walrusBlobId:storage.blobId,walrusBlobObjectId:storage.objectId,certCheckpoint:storage.certifiedAt,expiryEpoch:storage.endEpoch}]};
   const fields={id:saved.context.eventId,documentId:upload.rootId??upload.id,version:upload.revision,category:upload.category,manifestDigest:await manifestDigest(manifest),
     previousDigest:upload.previousDigest,expiresAt:new Date(Date.now()+240000).toISOString()};
   const {statement}=await post(base+'/attest',fields);
   const wallet=getWallets().get().find(w=>w.accounts.some(a=>a.address===upload.creator&&a.chains.includes('sui:testnet'))&&'sui:signPersonalMessage' in w.features);
   const account=wallet?.accounts.find(a=>a.address===upload.creator&&a.chains.includes('sui:testnet'));
   if(!wallet||!account)throw Error('Connect the document owner wallet.');
   const feature=wallet.features['sui:signPersonalMessage'] as {signPersonalMessage(input:object):Promise<{signature:string}>};
   const {signature}=await feature.signPersonalMessage({account,message:new TextEncoder().encode(statement)});
   await post(base+'/attest',{...fields,signature});
   if(saved.portable)await post(base+'/retrieval-manifest',{versionId:fields.id,manifest});
   const operation=await post(base+'/record-version',{versionId:fields.id});
   if(operation.state==='UNSIGNED')await sign(upload,operation.operationId);
   else setStatus('Document version registration · '+operation.state.replaceAll('_',' ').toLowerCase());
  }catch(e){setStatus(e instanceof Error?e.message:'Attestation unavailable.');}finally{setBusy(false);}
 }
 return <section aria-label="Prepare a protected document"><h4>Add a document</h4>
 <fieldset disabled={busy} onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault();setFile(e.dataTransfer.files[0]);}}>
 <label>Document category<select value={category} onChange={e=>setCategory(e.target.value)}>
 <option value="COMMERCIAL_DOCUMENT">Commercial document</option><option value="SUPPLIER_QUALIFICATION">Supplier qualification</option>
 <option value="QUOTATION">Quotation</option></select></label>
 <label>Drop a document or choose a file<input type="file" onChange={e=>setFile(e.target.files?.[0])}/></label>
 {file&&<p>{file.name} · {file.size.toLocaleString()} bytes · Local selection</p>}
 <button type="button" disabled={!file} onClick={prepare}>Prepare document policy</button></fieldset>
 <p role="status">{status}</p>
 <section aria-label="Shared documents"><h4>Shared with you</h4>
 {shared.length===0&&<p>No current document permissions.</p>}
 {shared.map(row=><article key={row.id}><strong>{row.category.replaceAll('_',' ').toLowerCase()}</strong>
 <p>Version {row.version} · Permission expires {new Date(row.expiresAt).toLocaleString()}</p>
 <button disabled={busy} onClick={()=>openShared(row)}>Open shared document</button>
 {preview?.id===row.id&&<div>{preview.text!==null&&<pre>{preview.text}</pre>}<a href={preview.url} download="procurement-document.bin">Download document</a>
 <button onClick={()=>setPreview(undefined)}>Close preview</button></div>}</article>)}</section>
 {uploads.map(u=><article key={u.id}><strong>{u.category.toLowerCase().replaceAll('_',' ')}</strong>
 <p>{u.storage?.certifiedAt?'Certification observed at checkpoint '+u.storage.certifiedAt+' · storage ends at epoch '+u.storage.endEpoch:u.storage?.objectId?'Storage registered · awaiting certification':u.policyObject?'Policy confirmed · awaiting encrypted storage':u.state.toLowerCase().replaceAll('_',' ')}</p>
 {u.policyObject&&<button disabled={busy} onClick={()=>encrypt(u)}>Encrypt or recover draft</button>}
 {u.policyObject&&!u.storage?.certifiedAt&&<button disabled={busy} onClick={()=>store(u)}>{u.storage?.objectId?'Upload ciphertext and authorize certification':'Review 14-epoch storage purchase'}</button>}
 {u.storage?.certifiedAt&&<p>Storage health · {u.storage.health.toLowerCase().replaceAll('_',' ')}{u.storage.checkedAt?' · checked '+new Date(u.storage.checkedAt).toLocaleString():''}</p>}
 {u.storage?.health==='EXPIRING'&&<button disabled={busy} onClick={async()=>{
   try{const op=await post(base+'/renew',{id:u.id,endEpoch:u.storage!.endEpoch!+14});
     if(op.state==='UNSIGNED')await sign(u,op.operationId);else setStatus('Renewal '+op.state.toLowerCase());}
   catch{setStatus('Renewal unavailable. Refresh storage status before retrying.');}
 }}>Review 14-epoch renewal</button>}
 {u.storage?.certifiedAt&&!u.versions?.length&&<button disabled={busy} onClick={()=>attest(u)}>Sign evidence record</button>}
 {u.versions?.map(v=><section key={v.id} aria-label={'Document version '+v.version}><p>Version {v.version} · {v.registration?.state==='STEP_CONFIRMED'?'Recorded at a verified checkpoint':v.registration?.state.toLowerCase().replaceAll('_',' ')??'Attested · awaiting registration'}</p>
 <p>{v.portable?'Protected envelope available for authorized retrieval.':'Portable envelope unavailable. Original ciphertext-only uploads require the original browser envelope.'}</p>
 <details><summary>Application-observed open requests</summary><p>Requests recorded here may precede wallet cancellation or failed decryption.</p>
 {v.openRequests?.length?<ul>{v.openRequests.map((r,i)=><li key={i}>{new Date(r.occurredAt).toLocaleString()} · {r.actor}</li>)}</ul>:<p>No requests recorded.</p>}</details>
 {v.registration?.state==='STEP_CONFIRMED'&&<details><summary>Manage recipients</summary>
 <label>Recipient organization ID<input value={organization} onChange={e=>setOrganization(e.target.value)}/></label>
 <label>Recipient wallet<input value={recipient} onChange={e=>setRecipient(e.target.value)}/></label>
 <label>Permission expires<input type="datetime-local" value={expiry} onChange={e=>setExpiry(e.target.value)}/></label>
 <button disabled={busy||!recipient||!organization||!expiry} onClick={()=>permission(u,v.id,false)}>Review grant</button>
 <button disabled={busy||!recipient||!organization} onClick={()=>permission(u,v.id,true)}>Review revocation</button></details>}
 {v.registration?.state==='STEP_CONFIRMED'&&!uploads.some(other=>other.rootId===(u.rootId??u.id)&&other.revision>u.revision)&&<button disabled={busy||!file} onClick={async()=>{
   setBusy(true);try{await post(base+'/replace',{id:newOrganizationId(),versionId:v.id});setUploads(await post(base+'/uploads',{}));setStatus('Replacement prepared. Encrypt the selected file for the new version.');}
   catch{setStatus('Replacement unavailable. Refresh the document history.');}finally{setBusy(false);}
 }}>Prepare replacement from selected file</button>}
 {(!v.registration||v.registration.state==='UNSIGNED')&&<button disabled={busy} onClick={async()=>{
   setBusy(true);
   try{const op=await post(base+'/record-version',{versionId:v.id});
     if(op.state==='UNSIGNED')await sign(u,op.operationId);else setStatus('Registration '+op.state.toLowerCase().replaceAll('_',' '));}
   catch{setStatus('Unable to resume document registration.');}finally{setBusy(false);}
 }}>Review version registration</button>}</section>)}
 {u.versions?.[0]?.registration?.state==='STEP_CONFIRMED'&&u.storage?.certifiedAt&&<button disabled={busy} onClick={()=>retrieve(u)}>Open protected document</button>}
 {preview?.id===u.id&&<section aria-label="Local document preview">{preview.text!==null&&<pre>{preview.text}</pre>}
 <a href={preview.url} download="procurement-document.bin">Download verified document</a>
 <button onClick={()=>setPreview(undefined)}>Close document</button></section>}
 {u.state==='UNSIGNED'&&<button disabled={busy} onClick={()=>sign(u)}>Authorize document policy</button>}</article>)}</section>;
}
