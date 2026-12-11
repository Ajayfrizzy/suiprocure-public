import {createHash,randomUUID} from 'node:crypto';
import {bcs} from '@mysten/sui/bcs';
import {Transaction} from '@mysten/sui/transactions';
import type {AmendmentOperation,ManagementOperation,Prisma,PrismaClient} from '@prisma/client';
import type {FastifyInstance} from 'fastify';
import {selectedCommercial,fulfillmentReview} from './agreement.js';
import type {AuthorityReader} from './organization.js';
import type {DeliveryEvent} from './delivery.js';

const bytes=bcs.vector(bcs.u8()),quantities=bcs.vector(bcs.u64());
const layout=bcs.struct('Amendment',{agreement:bcs.Address,escrow:bcs.Address,version:bcs.u64(),previous:bytes,allocated:quantities,
 remaining:quantities,totals:quantities,specification:bytes,deposit:bcs.u64(),refund:bcs.u64(),expires:bcs.u64()});
export type Amendment={agreement:string;escrow:string;version:string;previous:string;allocated:string[];
 remaining:string[];totals:string[];specification:string;deposit:string;refund:string;expires:string};
export function amendmentHash(t:Amendment){
 return createHash('sha256').update('suiprocure.amendment.v1\n').update(layout.serialize({...t,
  previous:Buffer.from(t.previous,'hex'),specification:Buffer.from(t.specification,'hex')}).toBytes()).digest('hex');
}
export function currentAmendment(db:Prisma.TransactionClient,award:string){
 return db.amendmentOperation.findFirst({where:{award,stage:'activate',checkpoint:{not:null}},orderBy:{version:'desc'}});
}
const bitFor=(stage:string)=>stage==='inspect'?1n:2n;
const roleFor=(stage:string)=>stage==='inspect'?'INSPECTOR':stage==='propose'?'SUPPLIER_APPROVER':'BUYER_APPROVER';
type Authority=NonNullable<Awaited<ReturnType<AuthorityReader>>>;
function grant(a:Authority,wallet:string,stage:string,agreement:string,bit=bitFor(stage)){
 return a.members.find(g=>g.wallet===wallet&&g.role===roleFor(stage)&&g.scope===(bit===2n?a.authorityId:agreement)&&
  g.status==='accepted'&&g.generation===a.generation&&g.expiresAt>Date.now()&&(BigInt(g.permissions??0)&bit)===bit);
}
export async function amendmentRelease(db:PrismaClient,op:ManagementOperation,read?:AuthorityReader){
 const row=await db.amendmentOperation.findUniqueOrThrow({where:{id:op.id}}),t=row.terms as Amendment;
 const a=await read?.(op.organization);
 if(!a||!a.active||a.network!=='sui:testnet'||a.packageId!==process.env.SUI_TESTNET_PACKAGE_ID||a.status!=='finalized'||
  a.checkpoint!==a.observedHead||a.organization!==op.organization||a.authorityId!==op.authorityId||a.generation!==op.generation||
  Number(t.expires)<=Date.now()||!grant(a,op.wallet,row.stage,t.agreement))return false;
 const head=await currentAmendment(db,row.award);
 if(row.version!==(head?.version??1)+1)return false;
 return row.stage!=='activate'||t.deposit==='0'||BigInt(grant(a,op.wallet,row.stage,t.agreement,4n)?.remainingMist??0)>=BigInt(t.deposit);
}
const uint={type:'string',pattern:'^(0|[1-9][0-9]{0,19})$'};
const list={type:'array',items:uint};
type Body={award:string;version:number;remaining?:string[];totals?:string[];specification?:string;expires?:string;commitment?:string};
export function amendmentRoutes(app:FastifyInstance,db:PrismaClient){
 for(const stage of ['propose','inspect','activate','history']){
  for(const side of stage==='history'?['buyer','supplier','inspector']:[stage==='propose'?'supplier':stage==='inspect'?'inspector':'buyer']){
   const role=stage==='history'?roleFor(side==='supplier'?'propose':side==='inspector'?'inspect':'activate'):roleFor(stage);
   app.post<{Params:{organization:string};Body:Body}>('/procurement/:organization/delivery/amendments/'+side+'/'+stage,{
    config:{procurementRole:role},schema:{body:{type:'object',additionalProperties:false,required:stage==='history'?['award']:['award','version'],
     properties:{award:{type:'string',format:'uuid'},version:{type:'integer',minimum:2,maximum:2147483647},remaining:list,totals:list,specification:{type:'string',pattern:'^([0-9a-f]{64})?$'},
     expires:uint,commitment:{type:'string',pattern:'^[0-9a-f]{64}$'}}}}},async(req,reply)=>{
    const body=req.body,org=req.params.organization,wallet=req.procurementWallet!,authority=req.procurementAuthority!;
    return db.$transaction(async tx=>{
     await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${body.award},0))`;
     const selection=await tx.commercialSelection.findUnique({where:{awardId:body.award}});
     if(!selection)return reply.code(404).send();
     const {terms,rfq}=await selectedCommercial(tx,selection.rfqId,selection.manifestDigest);
     if(org!==(side==='supplier'?selection.supplier:rfq.buyer))return reply.code(403).send();
     const confirmed={award:body.award,checkpoint:{not:null}};
     const fund=await tx.financialOperation.findFirst({where:{...confirmed,stage:'fund'}});
     if(!fund?.objectId)return reply.code(409).send();
     const auth=grant(authority,wallet,stage==='history'?(side==='supplier'?'propose':side==='inspector'?'inspect':'activate'):stage,fund.agreement);
     if(!auth?.nonce)return reply.code(403).send();
     const rows=await tx.amendmentOperation.findMany({where:confirmed,orderBy:[{version:'asc'},{checkpoint:'asc'}]});
     if(stage==='history'){
      const operations=await tx.managementOperation.findMany({where:{id:{in:rows.map(r=>r.id)}}});
      return rows.map(r=>{
       const op=operations.find(o=>o.id===r.id)!;
       return {...r,lineIds:(terms.lines as {lineId:string}[]).map(l=>l.lineId),checkpoint:String(r.checkpoint),reference:{version:1,network:'sui:testnet',packageId:process.env.SUI_TESTNET_ESCROW_PACKAGE_ID,
        agreement:fund.agreement,transaction:op.digest,checkpoint:String(r.checkpoint),event:'escrow::AmendmentObserved',termsDigest:r.commitment,signer:op.wallet}};
      });
     }
     const head=await currentAmendment(tx,body.award),prior=head?.terms as Amendment|undefined;
     if(body.version!==(head?.version??1)+1||await tx.financialOperation.findFirst({where:{...confirmed,stage:{in:['close','refund']}}}))return reply.code(409).send();
     const agreement=await tx.managementOperation.findFirstOrThrow({where:{authorityId:fund.agreement,action:'agreement_ratify',state:'CONFIRMED_AND_PROJECTED'}});
     const original=Transaction.from(agreement.transaction).getData().inputs;
     const buyer=original[0]?.UnresolvedObject?.objectId,supplier=original[1]?.UnresolvedObject?.objectId;
     if(!buyer||!supplier||authority.authorityId!==(side==='supplier'?supplier:buyer))return reply.code(403).send();
     const dispatches=await tx.deliveryOperation.findMany({where:{awardId:body.award,stage:'dispatch',observedAt:{not:null}}});
     const allocated=fund.totals.map((_,i)=>String(dispatches.reduce((n,d)=>n+BigInt(d.quantities[i]!),0n)));
     const proposal=rows.find(r=>r.stage==='propose'&&r.version===body.version&&r.commitment===body.commitment);
     let t:Amendment;
     if(stage==='propose'){
      const limits=prior?.remaining??(terms.lines as {quantity:string}[]).map(l=>l.quantity);
      if(!body.remaining||!body.totals||!body.expires||[body.remaining,body.totals].some(v=>v.length!==limits.length||v.some(x=>BigInt(x)>0xffffffffffffffffn))||
       body.remaining.some((q,i)=>(q==='0'&&body.totals![i]!=='0')||BigInt(q)+BigInt(allocated[i]!)>0xffffffffffffffffn))return reply.code(400).send();
      let released=0n;
      for(const [i,q] of limits.entries()){
       const assigned=BigInt(allocated[i]!)-BigInt(prior?.allocated[i]??0),price=BigInt((prior?.totals??fund.totals)[i]!);
       if(assigned<0n||assigned>BigInt(q))return reply.code(409).send();
       released+=price-(q==='0'?0n:price*assigned/BigInt(q));
      }
      const delta=body.totals.reduce((n,q)=>n+BigInt(q),0n)-released;
      t={agreement:fund.agreement,escrow:fund.objectId,version:String(body.version),previous:head?.commitment??await fulfillmentReview(tx,agreement),
       allocated,remaining:body.remaining,totals:body.totals,specification:body.specification??'',deposit:String(delta>0n?delta:0n),refund:String(delta<0n?-delta:0n),expires:body.expires};
     }else{
      if(!proposal?.proposal)return reply.code(409).send();
      t=proposal.terms as Amendment;
      if(JSON.stringify(allocated)!==JSON.stringify(t.allocated)||stage==='inspect'&&!t.specification||
       stage==='activate'&&t.specification&&!rows.some(r=>r.stage==='inspect'&&r.proposal===proposal.proposal))return reply.code(409).send();
     }
     if(BigInt(t.expires)<=BigInt(Date.now())||[t.deposit,t.refund,t.expires].some(v=>BigInt(v)>0xffffffffffffffffn))return reply.code(409).send();
     const commitment=amendmentHash(t);
     const existing=await tx.amendmentOperation.findMany({where:{award:body.award,stage,commitment}});
     for(const row of existing){
      const op=await tx.managementOperation.findUniqueOrThrow({where:{id:row.id}});
      if(!['EXPIRED_UNSIGNED','FAILED','REJECTED'].includes(op.state))return op.wallet===wallet?{operationId:op.id,wallet,state:op.state,terms:t,commitment}:reply.code(409).send();
     }
     const pkg=process.env.SUI_TESTNET_ESCROW_PACKAGE_ID;
     if(!pkg)return reply.code(503).send();
     const pt=new Transaction();pt.setSender(wallet);
     const vec=(s:string)=>pt.pure.vector('u8',Buffer.from(s,'hex'));
     const args:NonNullable<Parameters<Transaction['moveCall']>[0]['arguments']>=[pt.object(t.escrow),pt.object(t.agreement)];
     if(stage==='propose')args.push(pt.object(supplier),pt.pure.u64(auth.nonce),pt.pure.u64(t.version),vec(t.previous),
       ...[t.allocated,t.remaining,t.totals].map(q=>pt.pure.vector('u64',q)),vec(t.specification),pt.pure.u64(t.deposit),pt.pure.u64(t.refund),pt.pure.u64(t.expires));
     else{
      args.push(pt.object(proposal!.proposal!),pt.object(buyer));
      if(stage==='inspect')args.push(pt.pure.u64(auth.nonce),vec(commitment));
      else{
       const funding=grant(authority,wallet,stage,t.agreement,4n);
       if(BigInt(t.deposit)>BigInt(funding?.remainingMist??0))return reply.code(403).send();
       const [payment]=pt.splitCoins(pt.gas,[pt.pure.u64(t.deposit)]);
       args.push(pt.object(supplier),pt.pure.u64(auth.nonce),pt.pure.u64(funding?.nonce??'0'),vec(commitment),payment!);
      }
     }
     pt.moveCall({target:pkg+'::escrow::'+(stage==='inspect'?'consent':stage)+'_amendment',arguments:[...args,pt.object.clock()]});
     const id=randomUUID();
     await tx.managementOperation.create({data:{id,organization:org,wallet,authorityId:authority.authorityId,generation:authority.generation,
      state:'UNSIGNED',action:'amendment_'+stage,transaction:await pt.toJSON(),scanCheckpoint:BigInt(authority.checkpoint)}});
     await tx.amendmentOperation.create({data:{id,award:body.award,stage,commitment,version:body.version,terms:t,proposal:proposal?.proposal}});
     await tx.$executeRaw`SELECT append_security_audit(${wallet},'amendment.prepared',${id})`;
     return {operationId:id,wallet,state:'UNSIGNED',commitment,terms:t};
    });
   });
  }
 }
}

export function amendmentReceipt(row:Pick<AmendmentOperation,'commitment'|'stage'|'proposal'>,wallet:string,events:DeliveryEvent[],pkg:string){
 const matches=events.filter(e=>e.sender.address===wallet&&e.contents.type.repr===pkg+'::escrow::AmendmentObserved');
 if(matches.length!==1)return;
 const v=matches[0]!.contents.json;
 const raw=v.terms as Amendment;
 const hex=(s:string)=>Buffer.from(s,'base64').toString('hex');
 if(!raw||typeof v.proposal!=='string'||!/^0x[a-f0-9]{64}$/.test(v.proposal)||v.signer!==wallet||
  v.stage!==['','propose','inspect','activate'].indexOf(row.stage)||row.proposal&&row.proposal!==v.proposal)return;
 const t={...raw,previous:hex(raw.previous),specification:hex(raw.specification)};
 if(amendmentHash(t)!==row.commitment||hex(String(v.commitment))!==row.commitment)return;
 const balances={principal:String(v.principal),paid:String(v.paid),refunded:String(v.refunded),locked:String(v.locked)};
 if(Object.values(balances).some(s=>!/^(0|[1-9][0-9]*)$/.test(s))||BigInt(balances.principal)!==BigInt(balances.paid)+BigInt(balances.refunded)+BigInt(balances.locked))return;
 return {proposal:v.proposal,balances};
}
