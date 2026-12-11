import {type Amendment} from './amendments.js';
import type {DeliveryEvent} from './delivery.js';
import {createHash,randomUUID} from 'node:crypto';
import type {FastifyInstance} from 'fastify';
import type {PrismaClient} from '@prisma/client';
import {Transaction} from '@mysten/sui/transactions';
import {bcs} from '@mysten/sui/bcs';
import {fulfillmentReview,selectedCommercial} from './agreement.js';

const bytes=bcs.vector(bcs.u8());
const scheduleType=bcs.struct('Schedule',{agreement:bcs.Address,fulfillment:bytes,buyer_recipient:bcs.Address,
 supplier_recipient:bcs.Address,line_totals:bcs.vector(bcs.u64())});
const offerType=bcs.struct('Offer',{id:bcs.Address,schedule:scheduleType,signer:bcs.Address,nonce:bcs.u64(),expires:bcs.u64()});
const cancelType=bcs.struct('Cancellation',{id:bcs.Address,escrow:bcs.Address,signer:bcs.Address,nonce:bcs.u64(),expires:bcs.u64()});
export const escrowType=bcs.struct('Escrow',{id:bcs.Address,schedule:scheduleType,principal:bcs.u64(),limits:bcs.vector(bcs.u64()),settled:bcs.vector(bcs.u64()),
 funds:bcs.u64(),paid:bcs.u64(),refunded:bcs.u64(),closed:bcs.bool()});
const digest=(value:Parameters<typeof scheduleType.serialize>[0])=>createHash('sha256').update('suiprocure.settlement.v1\n').update(scheduleType.serialize(value).toBytes()).digest('hex');
const address={type:'string',pattern:'^0x[0-9a-f]{64}$'};
const uuid={type:'string',format:'uuid'};
type Body={award:string;lot?:string;buyerRecipient?:string;supplierRecipient?:string;totals?:string[]};
export function financeRoutes(app:FastifyInstance,db:PrismaClient){
 for(const stage of ['offer','fund','payout','consent','refund','close','overview']){
  for(const side of stage==='overview'?['buyer','supplier']:['offer','payout','consent'].includes(stage)?['supplier']:['buyer']){
   const role=side==='buyer'?'BUYER_APPROVER':'SUPPLIER_APPROVER';
   app.post<{Params:{organization:string};Body:Body}>('/procurement/:organization/'+side+'/finance/'+stage,{config:{procurementRole:role},
    schema:{body:{type:'object',additionalProperties:false,required:['award'],properties:{award:uuid,lot:uuid,buyerRecipient:address,supplierRecipient:address,
      totals:{type:'array',items:{type:'string',pattern:'^(0|[1-9][0-9]{0,19})$'}}}}}},async(req,reply)=>{
    const body=req.body,org=req.params.organization,wallet=req.procurementWallet!,authority=req.procurementAuthority!;
    if(body.lot&&stage!=='payout')return reply.code(400).send();
    return db.$transaction(async tx=>{
     await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${body.award},0))`;
     const selection=await tx.commercialSelection.findUnique({where:{awardId:body.award}});
     if(!selection)return reply.code(404).send();
     const {rfq,terms,manifest}=await selectedCommercial(tx,selection.rfqId,selection.manifestDigest);
     if(org!==(side==='buyer'?rfq.buyer:selection.supplier))return reply.code(403).send();
     const where={rfqId:selection.rfqId,manifestDigest:selection.manifestDigest,state:'CONFIRMED_AND_PROJECTED'};
     const agreement=await tx.managementOperation.findFirst({where:{...where,action:'agreement_ratify'}});
     if(!agreement||!await tx.managementOperation.findFirst({where:{...where,action:'fulfillment_ratify'}}))return reply.code(409).send();
     const original=Transaction.from(agreement.transaction).getData();
     const buyer=original.inputs[0]?.UnresolvedObject?.objectId,supplier=original.inputs[1]?.UnresolvedObject?.objectId;
     if(!buyer||!supplier||authority.authorityId!==(side==='buyer'?buyer:supplier))return reply.code(403).send();
     const history=await tx.financialOperation.findMany({where:{award:body.award},orderBy:{checkpoint:{sort:'desc',nulls:'last'}}});
     const ops=await tx.managementOperation.findMany({where:{id:{in:history.map(h=>h.id)}}});
     const confirmed=history.filter(h=>h.checkpoint!==null);
     const fund=confirmed.find(h=>h.stage==='fund'),offer=confirmed.find(h=>h.stage==='offer'),consent=confirmed.find(h=>h.stage==='consent');
     const amendments=await tx.amendmentOperation.findMany({where:{award:body.award,stage:'activate',checkpoint:{not:null}},orderBy:{version:'asc'}});
     const schedules=amendments.map(r=>r.terms as Amendment);
     const head=schedules.at(-1);
     const gross=String(schedules.reduce((n,t)=>n+BigInt(t.deposit),BigInt(terms.totalMist)));
     type Balance={principal:string;locked:string;paid:string;refunded:string};
     const observations=[...confirmed.filter(h=>h.locked!==null),...amendments.map(r=>r.balances)] as Balance[];
     const latest=observations.reduce<Balance|undefined>((last,b)=>!last||BigInt(b.principal)>BigInt(last.principal)||
       (b.principal===last.principal&&BigInt(b.locked)<BigInt(last.locked))?b:last,undefined);
     const lines=terms.lines as {lineId:string;quantity:string;lineTotalMist:string}[];
     const delivery=await tx.deliveryOperation.findMany({where:{awardId:body.award,observedAt:{not:null}}});
     const accepted=delivery.filter(d=>d.stage==='accept');
     const totals=offer?.totals??body.totals??lines.map(l=>l.lineTotalMist);
     const lineBalances=lines.map((l,i)=>{
       const quantity=accepted.reduce((n,d)=>n+BigInt(d.quantities[i]!),0n);
       let available=0n,reserved=0n,held=0n;
       for(const [index,schedule] of [undefined,...schedules].entries()){
        const version=index+1;
        const lots=new Set(delivery.filter(d=>d.stage==='dispatch'&&(d.revision??1)===version).map(d=>d.lot));
        const included=accepted.filter(d=>lots.has(d.lot));
        const good=included.reduce((n,d)=>n+BigInt(d.quantities[i]!),0n);
        const settled=included.filter(d=>confirmed.some(h=>h.stage==='payout'&&h.lot===d.lot)).reduce((n,d)=>n+BigInt(d.quantities[i]!),0n);
        const contested=delivery.filter(d=>lots.has(d.lot)&&(d.stage==='inspect'||d.stage==='challenge')).reduce((n,d)=>n+
          (d.stage==='inspect'?BigInt(d.contested[i]!):BigInt(d.quantities[i]!)+BigInt(d.rejected[i]!)),0n);
        const price=BigInt(schedule?.totals[i]??totals[i]??0),limit=BigInt(schedule?.remaining[i]??l.quantity);
        const entitlement=(q:bigint)=>limit===0n?0n:price*q/limit;
        available+=entitlement(good)-entitlement(settled);reserved+=entitlement(good+contested)-entitlement(good);held+=contested;
       }
       return {...l,accepted:String(quantity),contested:String(held),reserved:String(reserved),
         allocation:head?.totals[i]??totals[i],available:fund?String(available):'0'};
     });
     if(stage==='overview')return {principal:gross,locked:latest?.locked??'0',paid:latest?.paid??'0',refunded:latest?.refunded??'0',
       buyerRecipient:offer?.buyerRecipient??terms.buyerRecipientAddress??manifest.buyerRecipientAddress,
       supplierRecipient:offer?.supplierRecipient??terms.supplierRecipientAddress??manifest.supplierRecipientAddress,
       funded:!!fund,offered:!!offer,consented:!!consent,closed:confirmed.some(h=>['refund','close'].includes(h.stage)),
       lines:lineBalances,lots:accepted.filter(d=>!confirmed.some(h=>h.stage==='payout'&&h.lot===d.lot)).map(d=>d.lot),
       history:history.map(h=>({stage:h.stage,id:h.id,state:ops.find(o=>o.id===h.id)?.state,checkpoint:h.checkpoint?.toString(),digest:ops.find(o=>o.id===h.id)?.digest}))};
     const pkg=process.env.SUI_TESTNET_ESCROW_PACKAGE_ID;
     if(!pkg||!/^0x[a-f0-9]{64}$/.test(pkg))return reply.code(503).send();
     const pending=history.find(h=>!['FAILED','REJECTED','EXPIRED_UNSIGNED','CONFIRMED_AND_PROJECTED'].includes(ops.find(o=>o.id===h.id)!.state));
     if(pending){
       const op=ops.find(o=>o.id===pending.id)!;
       if(op.wallet===wallet&&pending.stage===stage&&pending.lot===(body.lot??null)&&
         (!body.buyerRecipient||body.buyerRecipient===pending.buyerRecipient)&&(!body.supplierRecipient||body.supplierRecipient===pending.supplierRecipient)&&
         (!body.totals||JSON.stringify(body.totals)===JSON.stringify(pending.totals)))return {operationId:op.id,state:op.state,wallet};
       return reply.code(409).send();
     }
     if(confirmed.some(h=>h.stage==='close'||h.stage==='refund'||(h.stage===stage&&h.lot===(body.lot??null))))return reply.code(409).send();
     const recipientB=offer?.buyerRecipient??body.buyerRecipient,recipientS=offer?.supplierRecipient??body.supplierRecipient;
     if(!recipientB||!recipientS||totals.length!==lines.length||totals.some((v,i)=>BigInt(v)<BigInt(lines[i]!.lineTotalMist))||
       totals.reduce((n,v)=>n+BigInt(v),0n)!==BigInt(terms.totalMist))return reply.code(400).send();
     for(const [fixed,proposed] of [[terms.buyerRecipientAddress??manifest.buyerRecipientAddress,recipientB],[terms.supplierRecipientAddress??manifest.supplierRecipientAddress,recipientS]])
      if(fixed&&fixed!==proposed)return reply.code(409).send();
     const grant=(bit:bigint,scope:string)=>authority.members.find(g=>g.wallet===wallet&&g.role===role&&g.scope===scope&&g.status==='accepted'&&
       g.generation===authority.generation&&g.expiresAt>Date.now()&&(BigInt(g.permissions??0)&bit)===bit);
     const commercial=grant(2n,authority.authorityId);
     if(!commercial?.nonce)return reply.code(403).send();
     const schedule={agreement:agreement.authorityId,fulfillment:Buffer.from(await fulfillmentReview(tx,agreement),'hex'),
       buyer_recipient:recipientB,supplier_recipient:recipientS,line_totals:totals};
     const scheduleDigest=digest(schedule);
     const t=new Transaction();t.setSender(wallet);
     const a=t.object(agreement.authorityId),nonce=t.pure.u64(commercial.nonce);
     const expires=()=>t.pure.u64(commercial.expiresAt);
     let args:Parameters<Transaction['moveCall']>[0]['arguments'];
     if(stage==='offer')args=[a,t.object(supplier),nonce,t.pure.address(recipientB),t.pure.address(recipientS),t.pure.vector('u64',totals),expires()];
     else if(stage==='fund'){
       const funding=grant(4n,agreement.authorityId);
       if(!funding?.nonce||BigInt(funding.remainingMist??0)<BigInt(terms.totalMist))return reply.code(403).send();
       if(!offer?.objectId)return reply.code(409).send();
       const [coin]=t.splitCoins(t.gas,[t.pure.u64(terms.totalMist)]);
       args=[a,t.object(offer.objectId),t.object(buyer),t.object(supplier),nonce,t.pure.u64(funding.nonce),t.pure.vector('u8',Buffer.from(scheduleDigest,'hex')),coin!];
     }else{
       if(!fund?.objectId)return reply.code(409).send();
       args=[t.object(fund.objectId),a];
       if(stage==='payout'){
        if(!body.lot||!accepted.some(d=>d.lot===body.lot))return reply.code(409).send();
        args.push(t.object(supplier),nonce,t.pure.vector('u8',Buffer.from(body.lot.replaceAll('-',''),'hex')));
       }else if(stage==='consent')args.push(t.object(supplier),nonce,expires());
       else if(stage==='refund'){
        if(!consent?.objectId)return reply.code(409).send();
        args.push(t.object(consent.objectId),t.object(buyer),t.object(supplier),nonce);
       }else args.push(t.object(buyer),nonce);
       if(['consent','refund'].includes(stage)&&delivery.some(d=>d.stage==='dispatch'))return reply.code(409).send();
     }
     const fn=stage==='offer'?'propose':stage==='consent'?'consent_unused_refund':stage==='refund'?'refund_unused':stage;
     t.moveCall({target:pkg+'::escrow::'+fn,arguments:[...args,t.object.clock()]});
     const id=randomUUID();
     await tx.managementOperation.create({data:{id,wallet,organization:org,authorityId:authority.authorityId,generation:authority.generation,
       action:'finance_'+stage,transaction:await t.toJSON(),state:'UNSIGNED',scanCheckpoint:BigInt(authority.checkpoint)}});
     await tx.financialOperation.create({data:{id,award:body.award,stage,agreement:agreement.authorityId,buyerRecipient:recipientB,supplierRecipient:recipientS,
       totals,principal:gross,scheduleDigest,lot:body.lot}});
     await tx.$executeRaw`SELECT append_security_audit(${wallet},'finance.prepared',${id})`;
     return {operationId:id,wallet,state:'UNSIGNED'};
    });
   });
  }
 }
}

type Output={address:string;asMoveObject?:{contents:{type:{repr:string};bcs:string}}};
export async function verifiedFinance(db:PrismaClient,id:string,wallet:string,outputs:(Output|null)[],events:DeliveryEvent[]=[]){
 const row=await db.financialOperation.findUniqueOrThrow({where:{id}});
 const pkg=process.env.SUI_TESTNET_ESCROW_PACKAGE_ID;
 const kind=row.stage==='offer'?'Offer':row.stage==='consent'?'Cancellation':'Escrow';
 const object=outputs.find(o=>o?.asMoveObject?.contents.type.repr===pkg+'::escrow::'+kind);
 if(!object?.asMoveObject)return;
 const bytes=object.asMoveObject.contents.bcs;
 const fund=await db.financialOperation.findFirst({where:{award:row.award,stage:'fund',checkpoint:{not:null}}});
 if(kind==='Offer'){
  const offer=offerType.fromBase64(bytes);
  if(offer.id!==object.address||offer.signer!==wallet||digest(offer.schedule)!==row.scheduleDigest)return;
  return {objectId:object.address};
 }
 if(kind==='Cancellation'){
  const c=cancelType.fromBase64(bytes);
  if(c.id!==object.address||c.signer!==wallet||c.escrow!==fund?.objectId)return;
  return {objectId:object.address};
 }
 const e=escrowType.fromBase64(bytes);
 if(e.id!==object.address||digest(e.schedule)!==row.scheduleDigest||e.principal!==row.principal||
   BigInt(e.paid)+BigInt(e.refunded)+BigInt(e.funds)!==BigInt(row.principal)||(row.stage!=='fund'&&e.id!==fund?.objectId))return;
 const selection=await db.commercialSelection.findUniqueOrThrow({where:{awardId:row.award}});
 const {terms}=await selectedCommercial(db,selection.rfqId,selection.manifestDigest);
 const limits=(terms.lines as {quantity:string}[]).map(l=>l.quantity);
 if(JSON.stringify(e.limits)!==JSON.stringify(limits)||e.settled.length!==limits.length)return;
 const amendments=await db.amendmentOperation.count({where:{award:row.award,stage:'activate',checkpoint:{not:null}}});
 if(amendments&&row.stage!=='fund'){
  const action=({payout:2,refund:3,close:4} as Record<string,number>)[row.stage];
  const recipient=row.stage==='payout'?row.supplierRecipient:row.stage==='refund'?row.buyerRecipient:'0x'+'0'.repeat(64);
  const matching=events.filter(event=>event.contents.type.repr===pkg+'::escrow::FinancialEvent'&&event.sender.address===wallet);
  const f=matching[0]?.contents.json;
  if(matching.length!==1||!f||f.escrow!==e.id||f.agreement!==row.agreement||f.action!==action||
     f.actor!==wallet||f.recipient!==recipient||f.principal!==e.principal||f.refunded!==e.refunded||f.paid!==e.paid||
     f.locked!==e.funds||e.closed!==(row.stage!=='payout')||(e.closed&&e.funds!=='0'))return;
  return {objectId:e.id,principal:e.principal,paid:e.paid,refunded:e.refunded,locked:e.funds};
 }
 const paidLots=await db.financialOperation.findMany({where:{award:row.award,stage:'payout',checkpoint:{not:null}}});
 const lots=paidLots.flatMap(p=>p.lot?[p.lot]:[]);
 if(row.stage==='payout'&&row.lot)lots.push(row.lot);
 const accepted=await db.deliveryOperation.findMany({where:{awardId:row.award,lot:{in:lots},stage:'accept',observedAt:{not:null}}});
 if(accepted.length!==lots.length)return;
 const settled=limits.map((_,i)=>accepted.reduce((n,d)=>n+BigInt(d.quantities[i]!),0n));
 if(settled.some((n,i)=>String(n)!==e.settled[i]||n>BigInt(limits[i]!)))return;
 const paid=settled.reduce((n,q,i)=>n+q*BigInt(row.totals[i]!)/BigInt(limits[i]!),0n);
 if(String(paid)!==e.paid||e.refunded!==(row.stage==='refund'?row.principal:'0')||
    e.closed!==['refund','close'].includes(row.stage)||(e.closed&&e.funds!=='0'))return;
 return {objectId:e.id,paid:e.paid,refunded:e.refunded,locked:e.funds};
}
