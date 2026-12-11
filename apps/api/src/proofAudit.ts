import {createHash,createHmac,createPrivateKey,createPublicKey,sign} from 'node:crypto';
import {canonicalEvidence} from '@suiprocure/contracts';
import type {PrismaClient} from '@prisma/client';

export function signReport<T extends object>(report:T,key=process.env.SUIPROCURE_PROOF_SIGNING_KEY){
 if(!key)return report;
 const privateKey=createPrivateKey(key);
 if(privateKey.asymmetricKeyType!=='ed25519')throw Error('Invalid report signing key');
 const publicKey=createPublicKey(privateKey).export({format:'der',type:'spki'}).toString('base64');
 return {...report,signature:{algorithm:'Ed25519',publicKey,
   value:sign(null,Buffer.from('suiprocure.report.v1\n'+canonicalEvidence(report)),privateKey).toString('base64')}};
}

// One operator-configured subscription per worker. The immutable operation table is the event source.
export async function relayProofs(db:PrismaClient,env=process.env,send=fetch){
 const endpoint=env.SUIPROCURE_PROOF_WEBHOOK,org=env.SUIPROCURE_PROOF_WEBHOOK_ORG,secret=env.SUIPROCURE_PROOF_WEBHOOK_SECRET;
 if(!endpoint||!org||!secret)return;
 const url=new URL(endpoint);
 if(url.protocol!=='https:'||url.username||url.password||url.hash||secret.length<32||
   !/^[0-9a-f-]{36}$/.test(org))throw Error('Invalid proof subscription');
 const subscription=createHash('sha256').update(canonicalEvidence([org,url.href])).digest('hex');
 const rows=await db.$queryRaw<{id:string;digest:string;checkpoint:bigint}[]>`
   SELECT m.id,m.digest,m.checkpoint FROM "ManagementOperation" m
   WHERE m.organization=${org}::uuid AND m.state='CONFIRMED_AND_PROJECTED' AND m.digest IS NOT NULL AND m.checkpoint IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM "ProofNotification" p WHERE p.subscription=${subscription} AND p.operation=m.id)
   ORDER BY m.checkpoint,m.id LIMIT 10`;
 for(const row of rows){
   const id=createHash('sha256').update(subscription+row.digest).digest('hex');
   const body=JSON.stringify({version:1,event:'transaction.finalized',id,network:'sui:testnet',transaction:row.digest,checkpoint:String(row.checkpoint)});
   const timestamp=String(Math.floor(Date.now()/1000));
   const signature=createHmac('sha256',secret).update(timestamp+'.'+body).digest('hex');
   const reply=await send(url,{method:'POST',headers:{'content-type':'application/json','x-proof-id':id,
     'x-proof-timestamp':timestamp,'x-proof-signature':signature},body,redirect:'error',signal:AbortSignal.timeout(4000)});
   // The acknowledgement is the HTTP status. Release an unused response stream on every attempt.
   await reply.body?.cancel();
   if(!reply.ok)throw Error('Proof receiver unavailable');
   await db.$executeRaw`INSERT INTO "ProofNotification" (subscription,operation) VALUES (${subscription},${row.id}::uuid) ON CONFLICT DO NOTHING`;
 }
}
