import test from 'node:test';
import assert from 'node:assert/strict';
import {encryptArtifact,decryptArtifact,manifestDigest} from '../dist/evidence.js';
const context={packageId:'0x'+'1'.repeat(64),agreementId:'00000000-0000-7000-8000-000000000001',agreementVersion:1,
 eventId:'00000000-0000-7000-8000-000000000002',artifactId:'A1',policyDigest:'sha256:'+'2'.repeat(64)};
test('ciphertext binds award, event, artifact and policy; corruption and denied key release fail',async()=>{
 const plain=new TextEncoder().encode('fictional document');
 let localTestKey;
 const wrap=async raw=>{localTestKey=raw.slice();return Uint8Array.of(1);};
 const artifact=await encryptArtifact(plain,context,wrap);
 const unwrap=async()=>localTestKey.slice();
 assert.deepEqual(await decryptArtifact(artifact,context,unwrap),plain);
 for(const patch of [{agreementId:context.eventId},{eventId:context.agreementId},{artifactId:'A2'},{policyDigest:'sha256:'+'3'.repeat(64)}])
   await assert.rejects(decryptArtifact(artifact,{...context,...patch},unwrap));
 await assert.rejects(decryptArtifact(artifact,context,async()=>{throw Error('synthetic denial');}));
 const corrupt=artifact.ciphertext.slice();corrupt[0]^=1;
 await assert.rejects(decryptArtifact({...artifact,ciphertext:corrupt},context,unwrap));
});
test('manifest digest is reproducible and distinguishes a successor version',async()=>{
 assert.equal(await manifestDigest({version:1,salt:'é'}),await manifestDigest({salt:'é',version:1}));
 assert.notEqual(await manifestDigest({version:1}),await manifestDigest({version:2}));
});
