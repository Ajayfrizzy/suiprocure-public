import type {ProcurementEvidenceReader} from './qualification.js';
import { registerLogin } from './login.js';
import {signReport} from './proofAudit.js';
import {parseReference,verifyReference} from './proof.js';
import Fastify from 'fastify';

import type { AuthorityReader } from './organization.js';

export function buildApp(readAuthority?: AuthorityReader, readEvidence?: ProcurementEvidenceReader) {
  const app = Fastify({
    logger: {
      redact: [
        'req.headers.authorization',
        'req.headers.cookie',
        'res.headers.set-cookie',
      ],
    },
    bodyLimit: 1_048_576,
  });

  let activeProofReads=0;
  app.post('/v1/verification', {bodyLimit:4096}, async(req,reply)=>{
    let reference;
    try {reference=parseReference(req.body);}
    catch {return reply.code(400).send({error:'Invalid public verification reference'});}
    if(activeProofReads>=8)return reply.header('Retry-After','2').code(503).send({error:'Verification readers busy'});
    activeProofReads++;
    try {return signReport(await verifyReference(reference));}
    finally {activeProofReads--;}
  });

  app.get('/health/live', async () => ({
    status: 'ok' as const,
    service: 'suiprocure-api',
  }));

  // No funds, proof, RPC connectivity, or database health claims on this route.
  app.get('/v1/system/capabilities', async () => ({
    network: 'testnet' as const,
    implementationPhase: 'TESTNET_INTEGRATION' as const,
    blockchain: 'NOT_VERIFIED' as const,
    walrus: 'NOT_VERIFIED' as const,
    seal: 'NOT_VERIFIED' as const,
    escrow: 'IMPLEMENTED_NOT_CHECKED_BY_THIS_ENDPOINT' as const,
  }));

  app.register(async identity => registerLogin(identity, readAuthority, readEvidence), {prefix:'/v1/auth'});
  return app;
}
