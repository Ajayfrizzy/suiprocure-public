// The verifier receives the trusted public key separately from the report.
import {readFile} from 'node:fs/promises';
import {createPublicKey,verify} from 'node:crypto';
import {canonicalEvidence} from '@suiprocure/contracts';

try {
  const [reportFile,trustedKeyFile]=process.argv.slice(2);
  if(!reportFile||!trustedKeyFile)throw Error('Usage: verify-report.mjs REPORT.json TRUSTED_PUBLIC_KEY.pem');
  const {signature,...body}=JSON.parse(await readFile(reportFile,'utf8'));
  const key=createPublicKey(await readFile(trustedKeyFile));
  if(key.asymmetricKeyType!=='ed25519'||signature?.algorithm!=='Ed25519'||
    signature.publicKey!==key.export({type:'spki',format:'der'}).toString('base64')||
    !verify(null,Buffer.from('suiprocure.report.v1\n'+canonicalEvidence(body)),key,Buffer.from(signature.value,'base64')))
    throw Error('Report signature or trusted signer mismatch');
  console.log('PASS — report signature matches the supplied trusted key');
} catch(error) {
  console.error(error.message);
  process.exitCode=1;
}
