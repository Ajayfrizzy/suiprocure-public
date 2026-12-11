import {hostedSyntheticRealm} from './hostedRealm.js';
import {qualificationConfig} from './qualificationRegistry.js';
import {relayProofs} from './proofAudit.js';
import {monitorStorage} from './storage.js';
import { discoverOperation, reconcileOperation } from './receipt.js';
import { PrismaClient } from '@prisma/client';
import { reconcile } from './projection.js';
import { registryConfig, registryReader } from './registry.js';
import { buildApp } from './app.js';
import { readConfig } from './config.js';

const config = readConfig();
if (process.env.SUIPROCURE_HOSTED_REALM !== undefined &&
    (!hostedSyntheticRealm(process.env) || !qualificationConfig(process.env))) {
  throw new Error('Invalid hosted synthetic Testnet configuration');
}
const registry = registryConfig(process.env);
const db = new PrismaClient();
const read = registry && registryReader(registry);
const readAndProject = read && (async (organization:string) => {
  const snapshot = await read(organization);
  await reconcile(db, snapshot);
  return snapshot;
});
const app = buildApp(readAndProject);
// Dependency readiness only: does not certify chain, storage, AI or commercial acceptance.
app.get('/health/ready', async (_request, reply) => {
  try {
    await db.$queryRaw`SELECT 1`;
    return {status:'ok', service:'suiprocure-api', database:'reachable'};
  } catch {
    return reply.code(503).send({status:'unavailable', service:'suiprocure-api'});
  }
});
if (registry && readAndProject) {
  let stopped = false;
  let timer:ReturnType<typeof setTimeout>;
  async function poll() {
    let cursor:string|undefined;
    try {
      await db.managementOperation.updateMany({where:{state:'UNSIGNED',createdAt:{lte:new Date(Date.now()-300000)}},
        data:{state:'EXPIRED_UNSIGNED'}});
      while (!stopped) {
        const pending = await db.managementOperation.findMany({where:{state:{in:['PENDING','POSSIBLY_SUBMITTED']},id:{gt:cursor}},
          orderBy:{id:'asc'},take:25});
        if (!pending.length) break;
        for (const operation of pending) {
          if (stopped) break;
          try { if(operation.state==='POSSIBLY_SUBMITTED') await discoverOperation(db,operation,registry!.genesis);
          else await reconcileOperation(db,operation,readAndProject!,registry!.genesis); }
          catch { app.log.warn({operationId:operation.id},'Receipt verification unavailable'); }
        }
        cursor = pending[pending.length-1]!.id;
      }
    } catch { app.log.warn('Pending operation scan unavailable'); }
    finally { if (!stopped) timer = setTimeout(poll,5000); }
  }
  let monitoring=false;
  const healthTimer=setInterval(async()=>{
    if(monitoring||stopped)return;
    monitoring=true;
    try{await relayProofs(db);}catch{app.log.warn('Proof notification pending');}
    try{await monitorStorage(db);}catch{app.log.warn('Storage observations unavailable');}finally{monitoring=false;}
  },60000);
  app.addHook('onReady',async()=>{timer=setTimeout(poll,0);});
  app.addHook('onClose',async()=>{stopped=true;clearInterval(healthTimer);clearTimeout(timer);});
}
app.addHook('onClose', async () => db.$disconnect());

try {
  await app.listen({ host: config.host, port: config.port });
} catch (error) {
  app.log.error(error);
  process.exitCode = 1;
}
