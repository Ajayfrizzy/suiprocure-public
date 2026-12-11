import {currentAmendment,type Amendment} from './amendments.js';
import {bcs} from '@mysten/sui/bcs';
import {randomUUID} from 'node:crypto';
import {Transaction} from '@mysten/sui/transactions';
import type {PrismaClient} from '@prisma/client';
import type {FastifyInstance} from 'fastify';
import {selectedCommercial,fulfillmentReview} from './agreement.js';

const roles={request_reinspection:'BUYER_APPROVER',consent_reinspection:'INSPECTOR',dispatch:'SUPPLIER_APPROVER',receive:'RECEIVING_OFFICER',inspect:'INSPECTOR',challenge:'BUYER_APPROVER',submit_evidence:'BUYER_APPROVER',accept:'BUYER_APPROVER'} as const;
type Stage=keyof typeof roles;
type Input={sequence?:number;expires?:string;lot:string;evidenceId?:string;quantities?:string[];rejected?:string[];contested?:string[]};
const uuid={type:'string',pattern:'^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'};
const vector={type:'array',items:{type:'string',pattern:'^(0|[1-9][0-9]{0,19})$'}};
export function deliveryRoutes(app:FastifyInstance,db:PrismaClient){
 for(const [workspace,role] of Object.entries({supplier:'SUPPLIER_APPROVER',buyer:'BUYER_APPROVER',receiving:'RECEIVING_OFFICER',inspector:'INSPECTOR'})){
  app.post<{Params:{organization:string}}>('/procurement/:organization/delivery/'+workspace+'/library',{config:{procurementRole:role}},async(req)=>{
   const org=req.params.organization,state=req.procurementAuthority!,wallet=req.procurementWallet!;
   const plans=await db.shipmentPlan.findMany({where:workspace==='supplier'?{supplier:org}:{awardId:{in:(await db.commercialSelection.findMany({
     where:{rfqId:{in:(await db.procurementRfq.findMany({where:{buyer:org},select:{id:true}})).map(r=>r.id)}},select:{awardId:true}})).map(a=>a.awardId)}},
     orderBy:{createdAt:'asc'}});
   const rows=[];
   for(const lot of new Set(plans.map(p=>p.shipmentId??p.id))){
    const plan=plans.find(p=>(p.shipmentId??p.id)===lot)!;
    if(!state.members.some(g=>g.wallet===wallet&&g.role===role&&(g.scope===plan.agreement||(['buyer','supplier'].includes(workspace)&&g.scope===state.authorityId))&&
      g.generation===state.generation&&g.status==='accepted'&&g.expiresAt>Date.now()&&(BigInt(g.permissions??0)&1n)===1n))continue;
    const selection=await db.commercialSelection.findUniqueOrThrow({where:{awardId:plan.awardId}});
    const {terms}=await selectedCommercial(db,selection.rfqId,plan.manifestDigest);
    const all=await db.deliveryOperation.findMany({where:{awardId:plan.awardId,observedAt:{not:null}},orderBy:{observedAt:'asc'}});
    const history=all.filter(h=>h.lot===lot);
    const events=await db.managementOperation.findMany({where:{id:{in:history.map(h=>h.id)}},select:{id:true,checkpoint:true,digest:true}});
    const evidence=await db.evidenceVersion.findMany({where:{awardId:plan.awardId,organization:org},select:{id:true,category:true,version:true,manifestDigest:true}});
    const confirmed=await db.managementOperation.findMany({where:{action:'evidence_record',state:'STEP_CONFIRMED',manifestDigest:{in:evidence.map(e=>e.manifestDigest)}},select:{manifestDigest:true}});
    const active=(await currentAmendment(db,plan.awardId))?.terms as Amendment|undefined;
    if(active&&plan.scheduleVersion!==Number(active.version)&&!history.some(h=>h.stage==='dispatch'))continue;
    if(active)(terms.lines as {quantity:string}[]).forEach((l,i)=>{l.quantity=String(BigInt(active.allocated[i]!)+BigInt(active.remaining[i]!));});
    rows.push({lot,award:plan.awardId,lines:(terms.lines as {lineId:string;unitCode:string;quantity:string}[]).map((l,i)=>({...l,
      planned:plans.filter(p=>(p.shipmentId??p.id)===lot&&p.lineId===l.lineId).reduce((s,p)=>s+BigInt(p.quantity.toFixed()),0n).toString(),
      outstanding:String(BigInt(l.quantity)-all.filter(e=>e.stage==='accept').reduce((s,e)=>s+BigInt(e.quantities[i]!),0n))})),
      challengeDeadline:history.some(h=>h.stage==='inspect')?String(history.find(h=>h.stage==='inspect')!.observedAt!+BigInt(terms.challengeWindowMs)):null,
      history:history.map(h=>{const event=events.find(e=>e.id===h.id)!;return {...h,observedAt:String(h.observedAt),checkpoint:String(event.checkpoint),digest:event.digest};}),
      evidence:evidence.filter(e=>confirmed.some(c=>c.manifestDigest===e.manifestDigest))});
   }
   return rows;
  });
 }
 for(const stage of Object.keys(roles) as Stage[]){
  const sides=stage==='request_reinspection'||stage==='challenge'||stage==='submit_evidence'?['buyer','supplier']:[stage==='dispatch'?'supplier':'buyer'];
  for(const side of sides){
   const role=side==='supplier'?'SUPPLIER_APPROVER':roles[stage];
   app.post<{Params:{award:string;organization:string};Body:Input}>('/procurement/:organization/'+side+'/awards/:award/delivery/'+stage,{
    config:{procurementRole:role},schema:{params:{type:'object',required:['award','organization'],properties:{award:uuid,organization:uuid}},
     body:{type:'object',required:['lot'],additionalProperties:false,properties:{sequence:{type:'integer',minimum:1,maximum:2147483647},expires:{type:'string',pattern:'^[0-9]{1,16}$'},lot:uuid,evidenceId:uuid,quantities:vector,rejected:vector,contested:vector}}}},
    async(req,reply)=>{
     const input=req.body,{organization,award}=req.params,state=req.procurementAuthority!,wallet=req.procurementWallet!;
     const pkg=process.env.SUI_TESTNET_FULFILLMENT_PACKAGE_ID;
     if(!pkg)return reply.code(503).send();
     return db.$transaction(async tx=>{
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${input.lot},0))`;
      const selection=await tx.commercialSelection.findUnique({where:{awardId:award}});
      if(!selection)return reply.code(404).send();
      const {terms,rfq}=await selectedCommercial(tx,selection.rfqId,selection.manifestDigest);
      if(organization!==(side==='supplier'?selection.supplier:rfq.buyer))return reply.code(403).send();
      const where={rfqId:selection.rfqId,manifestDigest:selection.manifestDigest,state:'CONFIRMED_AND_PROJECTED'};
      const agreement=await tx.managementOperation.findFirst({where:{...where,action:'agreement_ratify'}});
      if(!agreement||!await tx.managementOperation.findFirst({where:{...where,action:'fulfillment_ratify'}}))return reply.code(409).send();
      const plans=await tx.shipmentPlan.findMany({where:{awardId:award,agreement:agreement.authorityId,shipmentId:input.lot}});
      if(!plans.length)return reply.code(404).send();
      const scope=stage==='dispatch'?state.authorityId:agreement.authorityId;
      const grant=state.members.find(g=>g.wallet===wallet&&g.scope===scope&&g.role===role&&g.status==='accepted'&&
        g.generation===state.generation&&g.expiresAt>Date.now()&&(BigInt(g.permissions??0)&1n)===1n);
      if(!grant?.nonce)return reply.code(403).send();
      const history=await tx.deliveryOperation.findMany({where:{lot:input.lot,awardId:award}});
      const ops=await tx.managementOperation.findMany({where:{id:{in:history.map(h=>h.id)}}});
      const request=stage==='request_reinspection',consent=stage==='consent_reinspection';
      const confirmed=history.filter(h=>h.observedAt!==null);
      const lastRequest=confirmed.filter(h=>h.stage==='request_reinspection').sort((a,b)=>b.sequence!-a.sequence!)[0];
      const activeFinding=confirmed.filter(h=>h.stage==='consent_reinspection'&&!h.historical).sort((a,b)=>b.revision!-a.revision!)[0];
      const accepted=confirmed.some(h=>h.stage==='accept');
      const sequence=request?(lastRequest?.sequence??0)+1:consent?lastRequest?.sequence:null;
      const revision=request?2+confirmed.filter(h=>h.stage==='consent_reinspection').length:consent?lastRequest?.revision:stage==='challenge'?activeFinding?.revision:null;
      const expires=request?input.expires:consent?lastRequest?.requestExpiry:null;
      if(!request&&!consent&&(input.sequence!==undefined||input.expires!==undefined))return reply.code(400).send();
      if((request||consent)&&(!sequence||input.sequence!==sequence||!expires||BigInt(expires)<=BigInt(Date.now())||
        BigInt(expires)>BigInt(Date.now()+86400000)))return reply.code(409).send();
      const consumed=lastRequest&&confirmed.some(h=>h.stage==='consent_reinspection'&&h.sequence===lastRequest.sequence);
      if(request&&lastRequest&&!consumed&&Number(lastRequest.requestExpiry)>Date.now())return reply.code(409).send();
      if(consent&&(consumed||lastRequest?.historical!==accepted||ops.find(o=>o.id===confirmed.find(h=>h.stage==='inspect')?.id)?.wallet!==wallet))return reply.code(403).send();
      const prior=history.find(h=>!request&&!consent&&stage!=='challenge'&&stage!=='submit_evidence'&&h.stage===stage&&h.observedAt!==null);
      const pending=history.find(h=>{
       const operation=ops.find(o=>o.id===h.id)!;
       if(h.requestExpiry){
        // A pending proposal cannot prevent either party from exercising existing rights.
        if(['challenge','accept','submit_evidence'].includes(stage))return false;
        if(operation.state==='UNSIGNED'&&Number(h.requestExpiry)<=Date.now())return false;
       }
       return !['FAILED','REJECTED','EXPIRED_UNSIGNED','CONFIRMED_AND_PROJECTED'].includes(operation.state);
      });
      if(pending&&(request||consent))return reply.code(409).send();
      if(pending){
       const operation=ops.find(o=>o.id===pending.id)!;
       const evidence=input.evidenceId?await tx.evidenceVersion.findUnique({where:{id:input.evidenceId}}):null;
       const equal=(a:string[],b?:string[])=>JSON.stringify(a)===JSON.stringify(b??[]);
       if(operation.wallet===wallet&&pending.stage===stage&&pending.manifest===(evidence?.manifestDigest??null)&&
         (stage==='accept'||stage==='dispatch'||equal(pending.quantities,input.quantities))&&
         (stage!=='inspect'&&stage!=='challenge'||equal(pending.rejected,input.rejected))&&(stage!=='inspect'||equal(pending.contested,input.contested)))
         return {operationId:operation.id,state:operation.state,wallet};
       return reply.code(409).send();
      }
      if(prior)return reply.code(409).send();
      const previous={request_reinspection:'inspect',consent_reinspection:'request_reinspection',dispatch:null,receive:'dispatch',inspect:'receive',challenge:'inspect',submit_evidence:'inspect',accept:'inspect'}[stage];
      if(previous&&!history.some(h=>h.stage===previous&&h.observedAt!==null))return reply.code(409).send();
      if(!request&&!consent&&stage!=='submit_evidence'&&history.some(h=>h.stage==='accept'&&h.observedAt!==null))return reply.code(409).send();
      const lines=terms.lines as {lineId:string}[];
      const planned=lines.map(l=>plans.find(p=>p.lineId===l.lineId)?.quantity.toFixed()??'0');
      let quantities=stage==='dispatch'?planned:input.quantities??[];
      let rejected=input.rejected??[],contested=input.contested??[];
      const requiredVectors=request||stage==='inspect'?[quantities,rejected,contested]:stage==='challenge'?[quantities,rejected]:consent||stage==='accept'||stage==='submit_evidence'?[]:[quantities];
      if(requiredVectors.some(v=>v.length!==lines.length||v.some(q=>BigInt(q)>18446744073709551615n)))return reply.code(400).send();
      const inspection=history.find(h=>h.stage==='inspect'&&h.observedAt!==null);
      if(stage==='submit_evidence'&&(!history.some(h=>['inspect','challenge'].includes(h.stage)&&h.observedAt!==null&&h.contested.some(q=>BigInt(q)>0n))||
        quantities.length||rejected.length||contested.length))return reply.code(409).send();
      if(consent){quantities=lastRequest!.quantities;rejected=lastRequest!.rejected;contested=lastRequest!.contested;}
      if(request||consent||stage==='accept'||stage==='challenge'){
       const deadline=inspection!.observedAt!+BigInt(terms.challengeWindowMs);
       if((request||consent)?!accepted&&BigInt(expires!)>deadline:(BigInt(Date.now())>=deadline)!==(stage==='accept'))return reply.code(409).send();
       const baseline=activeFinding??inspection!;
       const challenges=history.filter(h=>h.revision===(activeFinding?.revision??null)&&h.stage==='challenge'&&h.observedAt!==null);
       const good=baseline.quantities.map((q,i)=>BigInt(q)-challenges.reduce((sum,h)=>sum+BigInt(h.quantities[i]!),0n));
       const bad=baseline.rejected.map((q,i)=>BigInt(q)-challenges.reduce((sum,h)=>sum+BigInt(h.rejected[i]!),0n));
       if(stage==='accept'){quantities=good.map(String);rejected=bad.map(String);}
       else if(stage==='challenge'&&(quantities.some((q,i)=>BigInt(q)>good[i]!)||rejected.some((q,i)=>BigInt(q)>bad[i]!)))return reply.code(409).send();
       const held=baseline.contested.map((q,i)=>String(BigInt(q)+challenges.reduce((sum,h)=>sum+BigInt(h.quantities[i]!)+BigInt(h.rejected[i]!),0n)
        +(stage==='challenge'?BigInt(quantities[i]!)+BigInt(rejected[i]!):0n)));
       if(request||consent){if(!accepted&&held.some((q,i)=>q!==contested[i]))return reply.code(409).send();}else contested=held;
      }
      if(stage==='receive'&&quantities.some((q,i)=>BigInt(q)>BigInt(planned[i]!)))return reply.code(409).send();
      if(request||stage==='inspect'){
       const receipt=history.find(h=>h.stage==='receive'&&h.observedAt!==null)!;
       if(quantities.some((q,i)=>BigInt(q)+BigInt(rejected[i]!)+BigInt(contested[i]!)!==BigInt(receipt.quantities[i]!)))return reply.code(409).send();
      }
      let document:string|null=null,version:number|null=null,manifest:string|null=null;
      if(request||['receive','inspect','challenge','submit_evidence'].includes(stage)){
       if(!input.evidenceId)return reply.code(400).send();
       const v=await tx.evidenceVersion.findFirst({where:{id:input.evidenceId,organization,awardId:award,agreement:agreement.authorityId}});
       if(!v||!await tx.managementOperation.findFirst({where:{action:'evidence_record',state:'STEP_CONFIRMED',manifestDigest:v.manifestDigest}}))return reply.code(409).send();
       const head=await tx.evidenceVersion.findFirst({where:{documentId:v.documentId},orderBy:{version:'desc'}});
       document=(await tx.evidenceUpload.findUniqueOrThrow({where:{id:v.documentId}})).policyObject;
       if(head?.id!==v.id||!document)return reply.code(409).send();
       version=v.version;manifest=v.manifestDigest;
       if(history.some(h=>h.manifest===manifest&&h.observedAt!==null))return reply.code(409).send();
      }
      if(consent){document=lastRequest!.evidence;version=lastRequest!.version;manifest=lastRequest!.manifest;}
      const t=new Transaction();t.setSender(wallet);
      const lot=t.pure.vector('u8',Buffer.from(input.lot.replaceAll('-',''),'hex'));
      const q=(v:string[])=>t.pure.vector('u64',v);
      const authority=[t.object(state.authorityId),t.pure.u64(grant.nonce)];
      const amendment=stage==='dispatch'?await currentAmendment(tx,award):null;
      if(stage==='dispatch'&&plans.some(p=>p.scheduleVersion!==(amendment?.version??1)))return reply.code(409).send();
      const args=stage==='dispatch'?[t.object(agreement.authorityId),...authority,lot,t.pure.vector('u8',Buffer.from(amendment?.commitment??await fulfillmentReview(tx,agreement),'hex')),q(quantities)]:
        [t.object(agreement.authorityId),lot,...authority];
      if(request||consent)args.push(t.pure.u64(sequence!));
      if(request)args.push(t.pure.u64(revision!),t.pure.u64(expires!),t.pure.bool(accepted));
      if(request||stage==='receive'||stage==='inspect'||stage==='challenge'||stage==='submit_evidence'){
       if(stage!=='submit_evidence')args.push(q(quantities));if(request||stage==='inspect'||stage==='challenge')args.push(q(rejected));if(request||stage==='inspect')args.push(q(contested));
       args.push(t.object(document!),t.pure.u64(version!),t.pure.vector('u8',Buffer.from(manifest!.slice(7),'hex')));
      }
      if(stage==='challenge'||stage==='accept')t.moveCall({target:pkg+'::delivery::assert_current_finding',arguments:[t.object(agreement.authorityId),lot,t.pure.u64(activeFinding?.revision??1)]});
      t.moveCall({target:pkg+'::'+(stage==='dispatch'?'terms':'delivery')+'::'+(stage==='accept'?'accept_undisputed':stage),arguments:[...args,t.object.clock()]});
      const id=randomUUID();
      await tx.managementOperation.create({data:{id,organization,wallet,authorityId:state.authorityId,generation:state.generation,
       action:'delivery_'+stage,state:'UNSIGNED',transaction:await t.toJSON(),scanCheckpoint:BigInt(state.checkpoint)}});
      await tx.deliveryOperation.create({data:{id,awardId:award,lot:input.lot,agreement:agreement.authorityId,stage,sequence:sequence??null,revision:amendment?.version??revision??null,requestExpiry:expires??null,historical:request||consent?accepted:null,quantities,rejected,contested,evidence:document,version,manifest}});
      await tx.$executeRaw`SELECT append_security_audit(${wallet},'delivery.prepared',${id})`;
      return {operationId:id,state:'UNSIGNED',wallet};
     });
    });
  }
 }
}

export type DeliveryEvent={sender:{address:string};contents:{type:{repr:string};json:Record<string,unknown>}};
export async function deliveryObservation(db:PrismaClient,id:string,wallet:string,events:DeliveryEvent[]){
 const row=await db.deliveryOperation.findUniqueOrThrow({where:{id}});
 const pkg=process.env.SUI_TESTNET_FULFILLMENT_PACKAGE_ID;
 const revisionEvent=['request_reinspection','consent_reinspection'].includes(row.stage);
 const type=pkg+(revisionEvent?'::delivery::RevisionObserved':row.stage==='accept'?'::delivery::AcceptanceRecorded':row.stage==='dispatch'?'::terms::ShipmentDispatched':'::delivery::DeliveryObserved');
 const matches=events.filter(e=>e.sender?.address===wallet&&e.contents?.type.repr===type);
 if(matches.length!==1)return;
 const value=matches[0]!.contents.json;
 const bytes=(v:unknown)=>typeof v==='string'&&Buffer.from(v,'base64').toString('base64')===v?Buffer.from(v,'base64').toString('hex'):null;
 if(value.agreement!==row.agreement||value.signer!==wallet||bytes(value.lot)!==row.lot.replaceAll('-','')||
    typeof value.time_ms!=='string'||!/^\d+$/.test(value.time_ms))return;
 const equal=(v:unknown,a:string[])=>Array.isArray(v)&&v.length===a.length&&v.every((q,i)=>q===a[i]);
 if(!equal(row.stage==='accept'?value.accepted:value.quantities,row.quantities))return;
 if(revisionEvent&&(value.sequence!==String(row.sequence)||value.revision!==String(row.revision)||value.expires!==row.requestExpiry||value.historical!==row.historical||BigInt(value.time_ms)>=BigInt(row.requestExpiry!)))return;
 if(row.stage==='dispatch'){
  const op=await db.managementOperation.findUniqueOrThrow({where:{id}});
  const call=Transaction.from(op.transaction).getData();
  const arg=call.commands[0]?.MoveCall?.arguments[4];
  if(arg?.$kind!=='Input'||bytes(value.commitment)===null||call.inputs[arg.Input]?.Pure?.bytes!==bcs.vector(bcs.u8()).serialize(Buffer.from(bytes(value.commitment)!,'hex')).toBase64())return;
 }else{
  if(!equal(value.rejected,row.rejected)||!equal(value.contested,row.contested))return;
  if(row.stage!=='accept'&&(value.stage!==({request_reinspection:5,consent_reinspection:6,receive:1,inspect:2,challenge:3,submit_evidence:4} as Record<string,number>)[row.stage]||
    value.document!==row.evidence||value.version!==String(row.version)||'sha256:'+bytes(value.manifest)!==row.manifest))return;
 }
 return BigInt(value.time_ms);
}
