import {currentAmendment} from './amendments.js';
import {escrowType} from './finance.js';
import {createHash,randomUUID} from 'node:crypto';
import {bcs} from '@mysten/sui/bcs';
import {Transaction} from '@mysten/sui/transactions';
import type {FastifyInstance} from 'fastify';
import type {PrismaClient,ManagementOperation} from '@prisma/client';
import {selectedCommercial} from './agreement.js';
import {ratifiedPanel} from './commercial.js';
import type {AuthorityReader} from './organization.js';
import type {DeliveryEvent} from './delivery.js';

const bytes=bcs.vector(bcs.u8()),addresses=bcs.vector(bcs.Address);
const ballot=bcs.struct('Ballot',{agreement:bcs.Address,lot:bytes,held:bcs.u64(),panel:addresses,opens:bcs.u64(),
 deadline:bcs.u64(),appeal_ms:bcs.u64(),voters:addresses,choices:bcs.vector(bytes),provisional:bytes,appeal_until:bcs.u64()});
export const caseLayout=bcs.struct('Case',{id:bcs.Address,agreement:bcs.Address,buyer:bcs.Address,supplier:bcs.Address,
 escrow:bcs.Address,trust:bcs.Address,award:bytes,lot:bytes,held:bcs.u64(),alternate:addresses,round:bcs.u8(),ballot,
 supplier_mist:bcs.u64(),buyer_mist:bcs.u64(),settled:bcs.bool()});
const hex=(v:number[])=>Buffer.from(v).toString('hex');
const uuidBytes=(v:string)=>Buffer.from(v.replaceAll('-',''),'hex');
const actions={propose_joint:0,countersign_joint:6,appeal_conflict:4,disclose:8,withdraw_disclosure:9,cast:2,open:1,escalate:3,default_buyer:7,settle:5} as const;
type Stage=keyof typeof actions;
type Intent={buyer:string;supplier:string;trust:string;primary:string[];alternate:string[];manifest:string;held?:string;
 reason?:string;supplierMist?:string;buyerMist?:string;decision?:string;buyerRecipient:string;supplierRecipient:string;principal:string};
type Observation={id:string;held:string;deadline:string;appealUntil:string;decision:string;round:number;
 supplierMist:string;buyerMist:string;settled:boolean;at:string};
type Output={address:string;asMoveObject?:{contents:{type:{repr:string};bcs:string}}};
export async function caseObservation(db:PrismaClient,op:ManagementOperation,outputs:(Output|null)[],events:DeliveryEvent[]){
 const row=await db.disputeOperation.findUniqueOrThrow({where:{id:op.id}});
 const intent=row.intent as Intent, stage=row.stage as Stage, pkg=process.env.SUI_TESTNET_DISPUTE_PACKAGE_ID;
 if(stage==='propose_joint'){
   const candidates=outputs.filter(o=>o?.asMoveObject?.contents.type.repr===pkg+'::dispute::JointOffer');
   const output=candidates[0];
   if(candidates.length!==1||!output?.asMoveObject||!row.caseId)return;
   const offer=bcs.struct('JointOffer',{id:bcs.Address,case_id:bcs.Address,org:bcs.Address,nonce:bcs.u64(),signer:bcs.Address,
     supplier:bcs.u64(),buyer:bcs.u64(),reason:bytes}).fromBase64(output.asMoveObject.contents.bcs);
   const args=Transaction.from(op.transaction).getData();
   const nonce=args.commands[0]?.MoveCall?.arguments[3];
   if(offer.id!==output.address||offer.case_id!==row.caseId||offer.org!==op.authorityId||offer.signer!==op.wallet||
      nonce?.$kind!=='Input'||args.inputs[nonce.Input]?.Pure?.bytes!==bcs.u64().serialize(offer.nonce).toBase64()||
      offer.supplier!==intent.supplierMist||offer.buyer!==intent.buyerMist||hex(offer.reason)!==intent.reason)return;
   return {id:row.caseId,offer:offer.id,organization:offer.org,signer:offer.signer,supplierMist:offer.supplier,buyerMist:offer.buyer,reason:hex(offer.reason)};
 }
 const matches=outputs.filter(o=>o?.asMoveObject?.contents.type.repr===pkg+'::dispute::Case');
 const obj=matches[0];
 if(matches.length!==1||!obj?.asMoveObject)return;
 const c=caseLayout.fromBase64(obj.asMoveObject.contents.bcs),b=c.ballot;
 const ev=events.filter(e=>e.contents.type.repr===pkg+'::dispute::CaseEvent'&&e.sender.address===op.wallet);
 const v=ev[0]?.contents.json;
 if(ev.length!==1||!v||v.action!==actions[stage]||v.actor!==op.wallet||v.case_id!==c.id||v.agreement!==row.agreement||
    v.lot!==uuidBytes(row.lot).toString('base64')||typeof v.at!=='string'||!/^\d+$/.test(v.at)||
    c.id!==obj.address||(row.caseId&&row.caseId!==c.id)||c.agreement!==row.agreement||c.escrow!==row.escrow||
    c.buyer!==intent.buyer||c.supplier!==intent.supplier||c.trust!==intent.trust||
    hex(c.award)!==uuidBytes(row.award).toString('hex')||hex(c.lot)!==uuidBytes(row.lot).toString('hex')||
    b.agreement!==c.agreement||hex(b.lot)!==hex(c.lot)||c.held!==b.held||BigInt(c.held)<=0n||
    BigInt(c.held)>BigInt(intent.principal)||(intent.held&&c.held!==intent.held)||
    c.round>1||JSON.stringify(c.alternate)!==JSON.stringify(intent.alternate)||
    JSON.stringify(b.panel)!==JSON.stringify(c.round===0?intent.primary:intent.alternate))return;
 if(c.settled!==(stage==='settle'))return;
 if(stage==='cast'){
   if(!intent.reason||!intent.supplierMist||!intent.buyerMist||v.reason!==Buffer.from(intent.reason,'hex').toString('base64')||
      BigInt(v.at)<BigInt(b.opens)||BigInt(v.at)>=BigInt(b.deadline)||b.voters.length!==b.choices.length||
      new Set(b.voters).size!==b.voters.length||!b.voters.every(w=>b.panel.includes(w))||b.voters.at(-1)!==op.wallet)return;
   const choice=voteDigest(c.agreement,c.lot,intent.supplierMist,intent.buyerMist,intent.reason);
   if(hex(b.choices.at(-1)!)!==choice)return;
   const quorum=b.choices.filter(v=>hex(v)===choice).length>=2;
   if(quorum?(hex(b.provisional)!==choice||c.supplier_mist!==intent.supplierMist||c.buyer_mist!==intent.buyerMist||
     BigInt(b.appeal_until)!==BigInt(v.at)+BigInt(b.appeal_ms)):b.provisional.length!==0)return;
 }
 if((stage==='disclose'||stage==='withdraw_disclosure')&&v.reason!==Buffer.from(intent.manifest.slice(7),'hex').toString('base64'))return;
 if(stage==='countersign_joint'&&(c.round!==1||hex(b.provisional)!==intent.decision||c.supplier_mist!==intent.supplierMist||
   c.buyer_mist!==intent.buyerMist||!intent.reason||v.reason!==Buffer.from(intent.reason,'hex').toString('base64')||
   BigInt(b.appeal_until)!==BigInt(v.at)+259200000n))return;
 if(stage==='open'&&(c.round!==0||b.voters.length||b.provisional.length||v.reason!==Buffer.from(intent.manifest.slice(7),'hex').toString('base64')))return;
 if(stage==='appeal_conflict'&&(v.reason!==Buffer.from(intent.manifest.slice(7),'hex').toString('base64')||
    b.opens!==v.at||BigInt(b.deadline)!==BigInt(v.at)+1209600000n||c.supplier_mist!=='0'||c.buyer_mist!=='0'))return;
 if((stage==='escalate'||stage==='appeal_conflict')&&(c.round!==1||b.provisional.length||b.voters.length))return;
 if(stage==='default_buyer'&&(c.round!==1||c.buyer_mist!==c.held||c.supplier_mist!=='0'||b.provisional.length!==32))return;
 let balances;
 if(stage==='settle'){
   if((intent.decision&&(hex(b.provisional)!==intent.decision||c.buyer_mist!==intent.buyerMist||c.supplier_mist!==intent.supplierMist))||b.provisional.length!==32||BigInt(v.at)<BigInt(b.appeal_until)||BigInt(c.supplier_mist)+BigInt(c.buyer_mist)!==BigInt(c.held))return;
   const escrow=outputs.find(o=>o?.address===row.escrow&&o.asMoveObject?.contents.type.repr===process.env.SUI_TESTNET_ESCROW_PACKAGE_ID+'::escrow::Escrow');
   if(!escrow?.asMoveObject)return;
   const vault=escrowType.fromBase64(escrow.asMoveObject.contents.bcs);
   if(vault.id!==row.escrow||vault.schedule.agreement!==row.agreement||vault.principal!==intent.principal||
      vault.schedule.buyer_recipient!==intent.buyerRecipient||vault.schedule.supplier_recipient!==intent.supplierRecipient)return;
   balances={locked:vault.funds,paid:vault.paid,refunded:vault.refunded};
   const transfers=events.filter(e=>e.contents.type.repr===process.env.SUI_TESTNET_ESCROW_PACKAGE_ID+'::escrow::FinancialEvent');
   if(transfers.length!==2)return;
   for(const [action,recipient,amount] of [[5,intent.supplierRecipient,c.supplier_mist],[6,intent.buyerRecipient,c.buyer_mist]] as const){
     const found=transfers.filter(e=>e.contents.json.action===action);
     const f=found[0]?.contents.json;
     if(found.length!==1||!f||found[0]!.sender.address!==op.wallet||f.actor!==op.wallet||f.recipient!==recipient||
       f.locked!==vault.funds||f.refunded!==vault.refunded||f.paid!==vault.paid||f.amount!==amount||f.agreement!==row.agreement||f.escrow!==row.escrow||f.principal!==intent.principal||
       ![f.paid,f.refunded,f.locked].every(n=>typeof n==='string'&&/^\d+$/.test(n))||
       BigInt(String(f.paid))+BigInt(String(f.refunded))+BigInt(String(f.locked))!==BigInt(intent.principal))return;
   }
 }
 return {id:c.id,held:c.held,deadline:b.deadline,appealUntil:b.appeal_until,decision:hex(b.provisional),round:c.round,
   supplierMist:c.supplier_mist,buyerMist:c.buyer_mist,settled:c.settled,at:v.at,...(balances?{balances}:{})};
}

export function disputeRoutes(app:FastifyInstance,db:PrismaClient){
 for(const side of ['buyer','supplier']){
 const role=side==='buyer'?'BUYER_APPROVER':'SUPPLIER_APPROVER';
 app.post<{Params:{organization:string};Body:{award:string;lot:string;stage:Stage|'overview';evidenceId?:string;expires?:string;voter?:string;supplierMist?:string;reason?:string;offerId?:string}}>(
 '/procurement/:organization/'+side+'/disputes',{config:{procurementRole:role},schema:{body:{type:'object',additionalProperties:false,
 required:['award','lot','stage'],properties:{award:{type:'string',format:'uuid'},lot:{type:'string',format:'uuid'},
 stage:{enum:['propose_joint','countersign_joint','appeal_conflict','disclose','withdraw_disclosure','open','escalate','default_buyer','settle','overview']},supplierMist:{type:'string',pattern:'^(0|[1-9][0-9]{0,19})$'},reason:{type:'string',minLength:1,maxLength:4000},offerId:{type:'string',format:'uuid'},voter:{type:'string',pattern:'^0x[0-9a-f]{64}$'},expires:{type:'string',pattern:'^[1-9][0-9]{0,15}$'},evidenceId:{type:'string',format:'uuid'}}}}},async(req,reply)=>{
 const {award,lot,stage,evidenceId}=req.body,org=req.params.organization,wallet=req.procurementWallet!,authority=req.procurementAuthority!;
 return db.$transaction(async tx=>{
   await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lot},0))`;
   const selection=await tx.commercialSelection.findUnique({where:{awardId:award}});
   if(!selection)return reply.code(404).send();
   const {rfq,terms}=await selectedCommercial(tx,selection.rfqId,selection.manifestDigest);
   if(org!==(side==='buyer'?rfq.buyer:selection.supplier))return reply.code(403).send();
   const panel=ratifiedPanel(terms);
   const fund=await tx.financialOperation.findFirst({where:{award,stage:'fund',checkpoint:{not:null}}});
   const acceptance=await tx.deliveryOperation.findFirst({where:{awardId:award,lot,stage:'accept',observedAt:{not:null}}});
   if(!panel||!fund?.objectId||acceptance?.agreement!==fund.agreement||!acceptance.contested.some(q=>BigInt(q)>0n))return reply.code(409).send();
   const grant=authority.members.find(g=>g.wallet===wallet&&g.role===role&&g.scope===(stage==='disclose'?authority.authorityId:fund.agreement)&&g.status==='accepted'&&
      g.generation===authority.generation&&g.expiresAt>Date.now()&&(BigInt(g.permissions??0)&1n)===1n);
   if(!grant?.nonce)return reply.code(403).send();
   const history=await tx.disputeOperation.findMany({where:{award,lot},orderBy:{checkpoint:{sort:'desc',nulls:'last'}}});
   const latest=history.filter(h=>h.observation&&h.stage!=='propose_joint').map(h=>h.observation as Observation)
     .sort((a,b)=>Number(BigInt(b.at)-BigInt(a.at))||Number(b.settled)-Number(a.settled)||b.round-a.round||b.decision.length-a.decision.length)[0];
   if(stage==='overview'){
     const voters=await tx.managementOperation.findMany({where:{id:{in:history.filter(h=>h.stage==='cast'&&h.checkpoint!==null).map(h=>h.id)}},select:{wallet:true}});
     return {offers:history.filter(h=>h.stage==='propose_joint'&&h.observation).map(h=>({id:h.id,...h.observation as object})),voters:voters.map(v=>v.wallet),current:latest??null,history:history.map(h=>({id:h.id,stage:h.stage,checkpoint:h.checkpoint?.toString()}))};
   }
   const pkg=process.env.SUI_TESTNET_DISPUTE_PACKAGE_ID;
   if(!pkg||!/^0x[0-9a-f]{64}$/.test(pkg))return reply.code(503).send();
   if(latest?.settled||(stage==='open')===Boolean(latest))return reply.code(409).send();
   const agreement=await tx.managementOperation.findFirstOrThrow({where:{authorityId:fund.agreement,manifestDigest:selection.manifestDigest,
     action:'agreement_ratify',state:'CONFIRMED_AND_PROJECTED'}});
   const parties=Transaction.from(agreement.transaction).getData().inputs;
   const buyer=parties[0]?.UnresolvedObject?.objectId,supplier=parties[1]?.UnresolvedObject?.objectId;
   if(!buyer||!supplier||(side==='buyer'?buyer:supplier)!==authority.authorityId)return reply.code(403).send();
   const t=new Transaction();t.setSender(wallet);
   const active=await currentAmendment(tx,award);
   const intent:Intent={buyer,supplier,trust:panel.trust,primary:panel.wallets.slice(0,3),alternate:panel.wallets.slice(3),
     manifest:'',principal:(active?.balances as {principal:string}|undefined)?.principal??fund.principal,buyerRecipient:fund.buyerRecipient,supplierRecipient:fund.supplierRecipient};
   if(stage==='open'||stage==='appeal_conflict'||stage==='disclose'||stage==='withdraw_disclosure'){
     if(!evidenceId)return reply.code(400).send();
     const doc=await tx.evidenceVersion.findFirst({where:{id:evidenceId,awardId:award,agreement:fund.agreement,organization:org}});
     if(!doc||!await tx.managementOperation.findFirst({where:{action:'evidence_record',state:'STEP_CONFIRMED',manifestDigest:doc.manifestDigest}}))return reply.code(409).send();
     const upload=await tx.evidenceUpload.findUniqueOrThrow({where:{id:doc.documentId}});
     if(!upload.policyObject)return reply.code(409).send();
     intent.manifest=doc.manifestDigest;
     if(stage==='appeal_conflict'){
       const voter=req.body.voter;
       if(!latest||latest.round!==0||!latest.decision||BigInt(Date.now())>=BigInt(latest.appealUntil)||
         !voter||!panel.wallets.slice(0,3).includes(voter))return reply.code(409).send();
       const votes=await tx.disputeOperation.findMany({where:{caseId:latest.id,stage:'cast',checkpoint:{not:null}}});
       if(!await tx.managementOperation.count({where:{id:{in:votes.map(v=>v.id)},wallet:voter,state:'CONFIRMED_AND_PROJECTED'}}))return reply.code(409).send();
       intent.held=latest.held;
       t.moveCall({target:pkg+'::dispute::appeal_conflict',arguments:[t.object(latest.id),t.object(fund.agreement),t.object(authority.authorityId),
         t.pure.u64(grant.nonce),t.object(panel.trust),t.pure.address(voter),t.object(upload.policyObject),t.pure.u64(doc.version),
         t.pure.vector('u8',Buffer.from(doc.manifestDigest.slice(7),'hex')),t.object.clock()]});
     }else if(stage!=='open'){
       if(!latest||stage==='disclose'&&(!req.body.expires||BigInt(req.body.expires)<=BigInt(Date.now())))return reply.code(409).send();
       Object.assign(intent,{held:latest.held,document:upload.policyObject,version:doc.version,versionId:doc.id,expires:req.body.expires??'0'});
       t.moveCall({target:pkg+'::dispute::'+stage,arguments:[t.object(latest.id),t.object(fund.agreement),t.object(authority.authorityId),
         t.pure.u64(grant.nonce),t.object(upload.policyObject),t.pure.u64(doc.version),
         ...(stage==='disclose'?[t.pure.vector('u8',Buffer.from(doc.manifestDigest.slice(7),'hex')),t.pure.u64(req.body.expires!)]:[]),t.object.clock()]});
     }else t.moveCall({target:pkg+'::dispute::open',arguments:[t.object(fund.agreement),t.object(fund.objectId),t.pure.vector('u8',uuidBytes(lot)),
       t.object(authority.authorityId),t.pure.u64(grant.nonce),t.object(upload.policyObject),t.pure.u64(doc.version),
       t.pure.vector('u8',Buffer.from(doc.manifestDigest.slice(7),'hex')),t.object.clock()]});
   }else if(stage==='propose_joint'||stage==='countersign_joint'){
     const now=BigInt(Date.now());
     if(!latest||latest.round!==1||latest.decision||now<BigInt(latest.deadline)||now>=BigInt(latest.deadline)+1209600000n)return reply.code(409).send();
     intent.held=latest.held;
     if(stage==='propose_joint'){
       if(!req.body.supplierMist||!req.body.reason?.trim()||BigInt(req.body.supplierMist)>BigInt(latest.held))return reply.code(400).send();
       intent.supplierMist=req.body.supplierMist;intent.buyerMist=String(BigInt(latest.held)-BigInt(intent.supplierMist));
       intent.reason=createHash('sha256').update(req.body.reason.normalize('NFC').trim()).digest('hex');
       t.moveCall({target:pkg+'::dispute::propose_joint',arguments:[t.object(latest.id),t.object(fund.agreement),t.object(authority.authorityId),
         t.pure.u64(grant.nonce),t.pure.u64(intent.supplierMist),t.pure.u64(intent.buyerMist),t.pure.vector('u8',Buffer.from(intent.reason,'hex')),t.object.clock()]});
     }else{
       const original=history.find(h=>h.id===req.body.offerId&&h.stage==='propose_joint'&&h.caseId===latest.id&&h.observation);
       if(!original)return reply.code(409).send();
       const offer=original.observation as {offer:string;organization:string;signer:string;reason:string;supplierMist:string;buyerMist:string};
       if(offer.organization!==(side==='buyer'?supplier:buyer)||offer.signer===wallet)return reply.code(403).send();
       Object.assign(intent,{reason:offer.reason,supplierMist:offer.supplierMist,buyerMist:offer.buyerMist});
       intent.decision=voteDigest(fund.agreement,Array.from(uuidBytes(lot)),offer.supplierMist,offer.buyerMist,offer.reason);
       t.moveCall({target:pkg+'::dispute::countersign_joint',arguments:[t.object(latest.id),t.object(fund.agreement),t.object(offer.offer),
         t.object(offer.organization),t.object(authority.authorityId),t.pure.u64(grant.nonce),t.pure.vector('u8',Buffer.from(intent.decision,'hex')),t.object.clock()]});
     }
   }else{
     if(!latest)return reply.code(409).send();
     const now=BigInt(Date.now());
     if(stage==='settle'?!latest.decision||now<BigInt(latest.appealUntil):
       latest.decision||latest.round!==(stage==='escalate'?0:1)||now<BigInt(latest.deadline)+(stage==='default_buyer'?1209600000n:0n))return reply.code(409).send();
     intent.held=latest.held;
     if(stage==='settle')Object.assign(intent,{decision:latest.decision,supplierMist:latest.supplierMist,buyerMist:latest.buyerMist});
     t.moveCall({target:pkg+'::dispute::'+stage,arguments:[t.object(latest.id),...(stage==='settle'?[t.object(fund.objectId)]:[]),t.object.clock()]});
   }
   const transaction=await t.toJSON();
   const pending=await tx.managementOperation.findFirst({where:{id:{in:history.map(h=>h.id)},state:{notIn:['CONFIRMED_AND_PROJECTED','FAILED','REJECTED','EXPIRED_UNSIGNED']}}});
   if(pending)return pending.wallet===wallet&&pending.transaction===transaction?{operationId:pending.id,state:pending.state,wallet}:reply.code(409).send();
   const id=randomUUID();
   await tx.managementOperation.create({data:{id,wallet,organization:org,authorityId:authority.authorityId,generation:authority.generation,
     action:'dispute_'+stage,transaction,state:'UNSIGNED',scanCheckpoint:BigInt(authority.checkpoint)}});
   await tx.disputeOperation.create({data:{id,award,lot,stage,agreement:fund.agreement,escrow:fund.objectId,caseId:latest?.id,intent}});
   await tx.$executeRaw`SELECT append_security_audit(${wallet},'dispute.prepared',${id})`;
   return {operationId:id,state:'UNSIGNED',wallet};
 });
 });
 }
}

export async function permitDisputeRelease(db:PrismaClient,op:ManagementOperation,read?:AuthorityReader){
 const row=await db.disputeOperation.findUniqueOrThrow({where:{id:op.id}});
 const intent=row.intent as Intent, state=await read?.(op.organization);
 return state?.network==='sui:testnet'&&state.packageId===process.env.SUI_TESTNET_PACKAGE_ID&&state.organization===op.organization&&
   state.active&&state.status==='finalized'&&state.checkpoint===state.observedHead&&state.authorityId===op.authorityId&&state.generation===op.generation&&
   state.members.some(g=>g.role===(state.authorityId===intent.buyer?'BUYER_APPROVER':'SUPPLIER_APPROVER')&&g.wallet===op.wallet&&
   g.status==='accepted'&&g.scope===(row.stage==='disclose'?state.authorityId:row.agreement)&&g.generation===state.generation&&g.expiresAt>Date.now()&&(BigInt(g.permissions??0)&1n)===1n);
}

export function voteDigest(agreement:string,lot:number[],supplier:string,buyer:string,reason:string){
  return createHash('sha256').update('suiprocure.dispute.decision.v1\n').update(bcs.Address.serialize(agreement).toBytes())
    .update(bytes.serialize(lot).toBytes()).update(bcs.u64().serialize(supplier).toBytes())
    .update(bcs.u64().serialize(buyer).toBytes()).update(Buffer.from(reason,'hex')).digest('hex');
}
