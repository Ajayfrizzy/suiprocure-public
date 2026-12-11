import {SuiGrpcClient} from '@mysten/sui/grpc';
import {walrus,blobIdFromInt} from '@mysten/walrus';
import {evidenceHash,unpackProtectedBlob,manifestDigest} from '@suiprocure/contracts';
import type {verifyReference} from './proof.js';

const walrusClient=new SuiGrpcClient({network:'testnet',baseUrl:'https://fullnode.testnet.sui.io:443'}).$extend(walrus());
const storage={
 async certificate(id:string){
   const [blob,{epoch}]=await Promise.all([walrusClient.walrus.getBlobObject(id),walrusClient.walrus.stakingState()]);
   return {object:blob.id,blob:blobIdFromInt(blob.blob_id),size:Number(blob.size),certified:blob.certified_epoch,
      start:blob.storage.start_epoch,end:blob.storage.end_epoch,epoch,deletable:blob.deletable};
 },
 async bytes(blobId:string){return walrusClient.walrus.readBlob({blobId});}
};
type Result=Awaited<ReturnType<typeof verifyReference>>;
export async function verifyEvidence(report:Result,manifest:unknown,reader=storage){
 const checks=report.checks;
 checks.manifest='UNKNOWN';checks.certification='UNKNOWN';
 if(checks.chain!=='PASS'||checks.package!=='PASS'||checks.execution!=='PASS'||checks.checkpoint!=='PASS')return;
 const records=report.observations.filter(o=>o.type==='evidence::ManifestRecorded');
 if(!records.length)return;
 const hash=await manifestDigest(manifest);
 const matches=records.some(({fields})=>{
   const bytes=fields.manifest;
   const hex=Array.isArray(bytes)&&bytes.length===32&&bytes.every(n=>Number.isInteger(n)&&n>=0&&n<=255)?
     Buffer.from(bytes).toString('hex'):typeof bytes==='string'&&/^[A-Za-z0-9+/]{43}=$/.test(bytes)?Buffer.from(bytes,'base64').toString('hex'):null;
   return hex!==null&&'sha256:'+hex===hash;
 });
 checks.manifest=matches?'PASS':'FAIL';
 if(!matches)return;
 const m=manifest as {schema:string;network:string;protectedBlobDigest?:string;artifacts?:{walrusBlobObjectId:string;walrusBlobId:string;ciphertextDigest:string}[]};
 const artifact=m?.artifacts?.[0];
 if(m?.schema!=='suiprocure.evidence.v1'||m.network!=='sui:testnet'||m.artifacts?.length!==1||!artifact||
   !/^0x[0-9a-f]{64}$/.test(artifact.walrusBlobObjectId)||!/^[\w-]{43}$/.test(artifact.walrusBlobId))return;
 try{
   const cert=await reader.certificate(artifact.walrusBlobObjectId);
   checks.certification=cert.object===artifact.walrusBlobObjectId&&cert.blob===artifact.walrusBlobId&&!cert.deletable&&
     cert.certified!==null&&cert.certified<=cert.epoch&&cert.start<=cert.epoch&&cert.end>cert.epoch?'PASS':'FAIL';
   if(checks.certification!=='PASS')return;
   if(!Number.isSafeInteger(cert.size)||cert.size<1||cert.size>32*1024*1024)return;
   const bytes=await reader.bytes(cert.blob);
   if(bytes.length!==cert.size||m.protectedBlobDigest&&await evidenceHash(bytes)!==m.protectedBlobDigest){
     checks.integrity='FAIL';return;
   }
   const ciphertext=m.protectedBlobDigest?unpackProtectedBlob(bytes).ciphertext:bytes;
   checks.integrity=await evidenceHash(ciphertext)===artifact.ciphertextDigest?'PASS':'FAIL';
   if(checks.integrity==='PASS')checks.availability='PASS';
 }catch{/* Availability requires a successful independent read. */}
}

export async function checkAttestation(report:Result,manifest:unknown,statement:string,signature:string){
 const {verifyPersonalMessageSignature}=await import('@mysten/sui/verify');
 const {canonicalEvidence}=await import('@suiprocure/contracts');
 const prefix='suiprocure.evidence.attestation.v1\n';
 if(report.checks.manifest!=='PASS')return 'UNKNOWN';
 try{
   const claims=JSON.parse(statement.slice(prefix.length));
   if(statement!==prefix+canonicalEvidence(claims)||claims.action!=='ATTEST_EVIDENCE'||claims.network!=='sui:testnet'||
     claims.packageId!==report.reference.packageId||claims.manifestDigest!==await manifestDigest(manifest)||
     !report.observations.some(o=>o.type==='evidence::ManifestRecorded'&&o.fields.agreement===claims.agreement&&
       o.fields.signer===claims.wallet&&String(o.fields.version)===String(claims.version)))return 'FAIL';
   await verifyPersonalMessageSignature(new TextEncoder().encode(statement),signature,{offline:true,address:claims.wallet});
   return 'PASS';
 }catch{return 'FAIL';}
}
