// Run against a dedicated headless Chrome CDP endpoint. Both external providers are synthetic.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
const bundle=await readFile(process.argv[2]);
const server=createServer((req,res)=>{
 if(req.url==='/app.js'){res.setHeader('content-type','text/javascript');res.end(bundle);}
 else res.end('<script src="/app.js"></script>');
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const origin='http://127.0.0.1:'+server.address().port;
const version=await fetch('http://127.0.0.1:9337/json/version').then(r=>r.json());
const ws=new WebSocket(version.webSocketDebuggerUrl);
await new Promise(r=>ws.onopen=r);
let seq=0;
const pending=new Map();
ws.onmessage=e=>{const m=JSON.parse(e.data);if(!m.id)return;const p=pending.get(m.id);pending.delete(m.id);if(m.error)p.reject(Error(m.error.message));else p.resolve(m.result);};
function call(method,params={},sessionId){return new Promise((resolve,reject)=>{const id=++seq;pending.set(id,{resolve,reject});ws.send(JSON.stringify({id,method,params,sessionId}));});}
async function evaluate(session,expression){
 const r=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true},session);
 if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description??r.exceptionDetails.text);
 return r.result.value;
}
const contexts=[];
async function ready(session){for(let i=0;i<100;i++){if(await evaluate(session,'typeof evidence==="object"'))return;await new Promise(r=>setTimeout(r,50));}throw Error('Browser module unavailable');}
async function browser(){
 const {browserContextId}=await call('Target.createBrowserContext');contexts.push(browserContextId);
 const {targetId}=await call('Target.createTarget',{url:origin,browserContextId});
 const {sessionId}=await call('Target.attachToTarget',{targetId,flatten:true});await ready(sessionId);return sessionId;
}
try{
 const owner=await browser(),recipient=await browser();
 const context={packageId:'0x'+'1'.repeat(64),agreementId:'00000000-0000-7000-8000-000000000001',eventId:'00000000-0000-7000-8000-000000000002',agreementVersion:1,artifactId:'A1',policyDigest:'sha256:'+'2'.repeat(64)};
 // Synthetic key service wraps the artifact DEK with a non-production fixed test KEK.
 const service="crypto.subtle.importKey('raw',new Uint8Array(32).fill(19),'AES-GCM',false,['encrypt','decrypt'])";
 const data=await evaluate(owner,`(async()=>{
  const key=await ${service},context=${JSON.stringify(context)};
  const artifact=await evidence.encryptArtifact(new TextEncoder().encode('fictional invoice'),context,async raw=>{
    const iv=crypto.getRandomValues(new Uint8Array(12));
    const wrapped=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv},key,raw));
    return Uint8Array.from([...iv,...wrapped]);
  });
  await evidence.storeEncryptedDraft({key:'draft',artifact,context,portable:true});
  const blob=evidence.protectedBlob(artifact);
  return {blob:[...blob],digest:await evidence.evidenceHash(blob),plaintextDigest:artifact.plaintextDigest,ciphertextDigest:artifact.ciphertextDigest};
 })()`);
 await call('Page.reload',{},owner);await ready(owner);
 assert.equal(await evaluate(owner,"(async()=>!!await evidence.loadEncryptedDraft('draft'))()"),true);
 assert.equal(await evaluate(recipient,"(async()=>!!await evidence.loadEncryptedDraft('draft'))()"),false);
 const clear=await evaluate(recipient,`(async()=>{
  const key=await ${service},blob=Uint8Array.from(${JSON.stringify(data.blob)});
  if(await evidence.evidenceHash(blob)!==${JSON.stringify(data.digest)})throw Error('Envelope integrity');
  const bytes=await evidence.decryptArtifact({...evidence.unpackProtectedBlob(blob),plaintextDigest:${JSON.stringify(data.plaintextDigest)},ciphertextDigest:${JSON.stringify(data.ciphertextDigest)}},
    ${JSON.stringify(context)},async envelope=>new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:envelope.slice(0,12)},key,envelope.slice(12))));
  return new TextDecoder().decode(bytes);
 })()`);
 assert.equal(clear,'fictional invoice');console.log('PASS independent browser contexts, encrypted IndexedDB reload, portable envelope decryption');
}finally{for(const browserContextId of contexts)await call('Target.disposeBrowserContext',{browserContextId});ws.close();server.close();}
