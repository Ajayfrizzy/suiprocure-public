import {TESTNET_V2_PACKAGE} from '@suiprocure/contracts';
import {readFile} from 'node:fs/promises';
import {verifyReference} from '../dist/proof.js';
import {verifyEvidence,checkAttestation} from '../dist/proofEvidence.js';
import {registryReader} from '../dist/registry.js';
import {genesis,originalPackage} from '../dist/proof.js';
try {
  const report=await verifyReference(JSON.parse(await readFile(process.argv[2],'utf8')));
  const manifest=process.argv.indexOf('--manifest');
  if(manifest>1){
    const content=JSON.parse(await readFile(process.argv[manifest+1],'utf8'));
    await verifyEvidence(report,content);
    const index=process.argv.indexOf('--attestation');
    if(index>1){
      const {statement,signature}=JSON.parse(await readFile(process.argv[index+1],'utf8'));
      report.checks.manifestAttribution=await checkAttestation(report,content,statement,signature);
    }
  }
  const authority=process.argv.indexOf('--authority');
  if(authority>1){
    const [organization,wallet,role]=process.argv.slice(authority+1,authority+4);
    try{
      const state=await registryReader({packageId:originalPackage,approvedV2:TESTNET_V2_PACKAGE,genesis,registry:'0xc686fa32366258c18e082ab321decfc19b1c626383c027fe6f541d4c02d77121'})(organization);
      report.currentAuthority={organization,wallet,role,checkpoint:state.checkpoint,status:state.active&&state.members.some(m=>
        m.wallet===wallet&&m.role===role&&m.scope===state.authorityId&&m.generation===state.generation&&m.status==='accepted'&&m.expiresAt>Date.now())?'PASS':'FAIL'};
    }catch{report.currentAuthority={status:'UNKNOWN'};}
  }
  if(report.currentAuthority)report.checks.currentAuthority=report.currentAuthority.status;
  console.log(JSON.stringify(report,null,2));
  process.exitCode=Object.values(report.checks).includes('FAIL')?1:Object.values(report.checks).includes('UNKNOWN')?2:0;
} catch(error) {
  console.error(error.message);
  process.exitCode=2;
}
