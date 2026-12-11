export type ArtifactContext = {
  packageId:string; agreementId:string; agreementVersion:number; eventId:string; artifactId:string; policyDigest:string;
};
const encoder=new TextEncoder();
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export function canonicalEvidence(value:unknown):string {
  if(typeof value==='string'&&!/[\uD800-\uDFFF]/u.test(value))return JSON.stringify(value);
  if(typeof value==='boolean'||value===null||Number.isSafeInteger(value))return JSON.stringify(value);
  if(Array.isArray(value))return '['+value.map(canonicalEvidence).join(',')+']';
  if(value&&typeof value==='object'&&Object.getPrototypeOf(value)===Object.prototype){
    const record=value as Record<string,unknown>;
    return '{'+Object.keys(record).sort().map(key=>canonicalEvidence(key)+':'+canonicalEvidence(record[key])).join(',')+'}';
  }
  throw Error('Unsupported evidence value');
}
export async function evidenceHash(bytes:Uint8Array){
  const hash=await crypto.subtle.digest('SHA-256',new Uint8Array(bytes));
  return 'sha256:'+Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,'0')).join('');
}
export function manifestDigest(manifest:unknown){
  return evidenceHash(encoder.encode('suiprocure.evidence.v1\n'+canonicalEvidence(manifest)));
}
export async function associatedData(c:ArtifactContext){
  if(!/^0x[0-9a-f]{64}$/.test(c.packageId)||!uuid.test(c.agreementId)||!uuid.test(c.eventId)||
    !Number.isSafeInteger(c.agreementVersion)||c.agreementVersion<1||!c.artifactId||!/^sha256:[a-f0-9]{64}$/.test(c.policyDigest))
    throw Error('Invalid evidence context');
  const context={schema:'suiprocure.evidence.v1',network:'sui:testnet',packageId:c.packageId,agreementId:c.agreementId,
    agreementVersion:c.agreementVersion,eventId:c.eventId,artifactId:c.artifactId,policyDigest:c.policyDigest};
  const hash=await evidenceHash(encoder.encode('suiprocure.evidence.context.v1\n'+canonicalEvidence(context)));
  return Uint8Array.from(hash.slice(7).match(/../g)!,s=>parseInt(s,16));
}
export async function encryptArtifact(plaintext:Uint8Array,context:ArtifactContext,wrap:(key:Uint8Array,aad:Uint8Array)=>Promise<Uint8Array>){
  const aad=await associatedData(context);
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const raw=crypto.getRandomValues(new Uint8Array(32));
  try{
    const key=await crypto.subtle.importKey('raw',raw,'AES-GCM',false,['encrypt']);
    const ciphertext=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad},key,new Uint8Array(plaintext)));
    const envelope=await wrap(raw,aad);
    if(!envelope.length)throw Error('Key envelope unavailable');
    return {ciphertext,iv,envelope,plaintextDigest:await evidenceHash(plaintext),ciphertextDigest:await evidenceHash(ciphertext)};
  }finally{raw.fill(0);}
}
export async function decryptArtifact(artifact:Awaited<ReturnType<typeof encryptArtifact>>,context:ArtifactContext,
  unwrap:(envelope:Uint8Array,aad:Uint8Array)=>Promise<Uint8Array>){
  if(await evidenceHash(artifact.ciphertext)!==artifact.ciphertextDigest)throw Error('Ciphertext integrity failed');
  const aad=await associatedData(context),raw=await unwrap(artifact.envelope,aad);
  try{
    if(raw.length!==32)throw Error('Invalid artifact key');
    const key=await crypto.subtle.importKey('raw',new Uint8Array(raw),'AES-GCM',false,['decrypt']);
    const bytes=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:artifact.iv,additionalData:aad},key,artifact.ciphertext));
    if(await evidenceHash(bytes)!==artifact.plaintextDigest)throw Error('Plaintext integrity failed');
    return bytes;
  }finally{raw.fill(0);}
}

// New blobs carry the Seal-protected envelope alongside the encrypted payload.
// Legacy browser drafts retain their original byte representation and blob ID.
export function protectedBlob(artifact:Awaited<ReturnType<typeof encryptArtifact>>){
 const header=new Uint8Array(20);
 header.set([83,80,69,1]);new DataView(header.buffer).setUint32(4,artifact.envelope.length);
 header.set(artifact.iv,8);
 const blob=new Uint8Array(header.length+artifact.envelope.length+artifact.ciphertext.length);
 blob.set(header);blob.set(artifact.envelope,20);blob.set(artifact.ciphertext,20+artifact.envelope.length);
 return blob;
}
export function unpackProtectedBlob(blob:Uint8Array){
 const size=blob.byteLength>=20?new DataView(blob.buffer,blob.byteOffset,blob.byteLength).getUint32(4):0;
 if(blob[0]!==83||blob[1]!==80||blob[2]!==69||blob[3]!==1||size<=32||size>65536||20+size+16>blob.length)
   throw Error('Protected document format is invalid.');
 return {iv:blob.slice(8,20),envelope:blob.slice(20,20+size),ciphertext:blob.slice(20+size)};
}

export async function decryptProtectedBlob(blob:Uint8Array,context:ArtifactContext,
  digests:{plaintextDigest:string;ciphertextDigest:string;protectedBlobDigest:string},
  unwrap:(envelope:Uint8Array,aad:Uint8Array)=>Promise<Uint8Array>){
  if(await evidenceHash(blob)!==digests.protectedBlobDigest)throw Error('Protected envelope integrity check failed.');
  return decryptArtifact({...unpackProtectedBlob(blob),...digests},context,unwrap);
}
