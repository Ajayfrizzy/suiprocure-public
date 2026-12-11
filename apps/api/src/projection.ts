import { createHash } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import type { VerifiedSnapshot } from './registry.js';

export async function reconcile(db:PrismaClient,snapshot:VerifiedSnapshot) {
  const {checkpoint,observedHead,checkpointDigest,...state} = snapshot;
  if (observedHead !== checkpoint || state.status !== 'finalized') throw new Error('Unfinalized snapshot');
  const members = [...state.members].sort((a,b) => BigInt(a.nonce!) < BigInt(b.nonce!) ? -1 : 1);
  const stateHash = createHash('sha256').update(JSON.stringify({...state,members})).digest('hex');
  const row = {organization:state.organization,authorityId:state.authorityId,registry:state.registry,
    packageId:state.packageId,version:BigInt(state.version),generation:BigInt(state.generation),
    checkpoint:BigInt(checkpoint),checkpointDigest,stateHash,snapshot:{...snapshot,members}};
  await db.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${row.organization}, 0))`;
    const prior = await tx.authorityProjection.findUnique({where:{organization:row.organization}});
    if (prior) {
      if (prior.authorityId !== row.authorityId || prior.registry !== row.registry || prior.packageId !== row.packageId ||
        prior.checkpoint > row.checkpoint || prior.version > row.version || prior.generation > row.generation ||
        (prior.version === row.version && prior.stateHash !== stateHash) ||
        (prior.checkpoint === row.checkpoint && (prior.checkpointDigest !== checkpointDigest || prior.stateHash !== stateHash))) {
        throw new Error('Conflicting authority projection');
      }
      if (prior.checkpoint === row.checkpoint) return;
    }
    await tx.authorityProjection.upsert({where:{organization:row.organization},create:row,update:row});
    await tx.$executeRaw`SELECT append_security_audit('sui:testnet','registry.reconcile',${[row.organization,checkpoint,checkpointDigest,stateHash].join('/')})`;
  });
}
