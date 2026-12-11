// Build the API first. This command only queries PostgreSQL and Sui GraphQL.
import {PrismaClient} from '@prisma/client';
import {SuiGraphQLClient} from '@mysten/sui/graphql';
import {registryReader} from '../dist/registry.js';
import {registrationTrust} from '../dist/registration.js';
import {matchesTransaction} from '../dist/receipt.js';

const stages=['registration_request','registration_registrar','registration_verifier','registration_complete',
  'invite','accept','revoke','propose_rotation','accept_rotation'];
const report={network:'sui:testnet',source:'live Testnet GraphQL',registeredIdentities:'fictional',
  organization:process.argv[2]??null,observations:[],manualGates:['auditor roster confidentiality',
  'bounded grant consumption and revoked grant denial','controller projection and cross-tenant denial',
  'single issuer, mismatched, duplicate and expired registration denials','issuer configuration and upgrade-cap custody',
  'guardian quorum, duplicate vote and early execution denial','48-hour guardian completion and notices',
  'guardian cancellation','wallet interruption, cancellation and account switch on desktop and mobile','lost callback and restart']};
report.scenarios=Object.fromEntries([...stages,...report.manualGates].map(name=>[name,{status:'NOT_EXECUTED'}]));
const db=new PrismaClient();
try {
  const config=registrationTrust(process.env);
  if(!report.organization)throw Error('Provide an organization UUIDv7');
  const snapshot=await registryReader(config)(report.organization);
  Object.assign(report,{packageId:config.packageId,registry:config.registry,authority:snapshot.authorityId,
    checkpoint:snapshot.checkpoint,checkpointDigest:snapshot.checkpointDigest});
  const ops=await db.managementOperation.findMany({where:{organization:report.organization},orderBy:{createdAt:'asc'}});
  const client=new SuiGraphQLClient({network:'testnet',url:'https://graphql.testnet.sui.io/graphql'});
  for(const op of ops){
    if(!op.digest)continue;
    const result=await client.query({query:'query($d:String!){transaction(digest:$d){transactionBcs effects{status checkpoint{sequenceNumber digest}}}}',
      variables:{d:op.digest},signal:AbortSignal.timeout(5000)});
    const tx=result.data?.transaction;
    const verified=!result.errors?.length && !!tx?.effects?.checkpoint?.digest && tx.effects.status==='SUCCESS' &&
      matchesTransaction(op.transaction,tx.transactionBcs,op.digest) && ['STEP_CONFIRMED','CONFIRMED_AND_PROJECTED'].includes(op.state);
    if(result.errors?.length || !tx?.effects?.checkpoint?.digest) {
      if(stages.includes(op.action))report.scenarios[op.action]={status:'BLOCKED',digest:op.digest,reason:'Finalized evidence unavailable'};
      continue;
    }
    if(stages.includes(op.action) && report.scenarios[op.action].status!=='FAILED')
      report.scenarios[op.action]={status:verified?'PASSED':'FAILED',digest:op.digest,checkpoint:tx.effects.checkpoint};
    report.observations.push({action:op.action,digest:op.digest,verified,checkpoint:tx?.effects?.checkpoint??null});
  }
  report.missing=stages.filter(action=>!report.observations.some(o=>o.action===action && o.verified));
  report.status=Object.values(report.scenarios).some(s=>s.status==='FAILED')?'FAILED':'INCOMPLETE';
  process.exitCode=1;
}catch(error){report.status='BLOCKED';report.reason=error.message;for(const stage of stages)if(report.scenarios[stage].status==='NOT_EXECUTED')report.scenarios[stage]={status:'BLOCKED',reason:error.message};process.exitCode=1;}
finally{await db.$disconnect();console.log(JSON.stringify(report,null,2));}
