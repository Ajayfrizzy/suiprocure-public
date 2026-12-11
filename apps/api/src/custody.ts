import {randomUUID} from 'node:crypto';
import {Transaction} from '@mysten/sui/transactions';
import type {PrismaClient,CustodyOperation} from '@prisma/client';
import type {FastifyInstance} from 'fastify';
import type {AuthorityReader} from './organization.js';
import type {DeliveryEvent} from './delivery.js';

const terminal=['FAILED','EXPIRED_UNSIGNED','REJECTED'];
const names=['assign','pickup','handover','deliver'];
const uuid={type:'string',format:'uuid'};
const bytes=(id:string)=>Buffer.from(id.replaceAll('-',''),'hex');
type Input={lot:string;stage:string;carrier:string;wallet:string;evidenceId:string;sequence:number};
export function custodyRoutes(app:FastifyInstance,db:PrismaClient,read?:AuthorityReader){
 app.post<{Params:{organization:string}}>('/procurement/:organization/delivery/custody/history',{
  config:{procurementRole:'CARRIER_AGENT'}},async req=>{
    const org=req.params.organization,snapshot=req.procurementAuthority!,actor=req.procurementWallet!;
    const grants=snapshot.members.filter(g=>g.wallet===actor&&g.status==='accepted'&&g.generation===snapshot.generation&&
      g.expiresAt>Date.now()&&(BigInt(g.permissions??0)&1n)===1n);
    const scopes=grants.filter(g=>g.role==='CARRIER_AGENT').map(g=>g.scope);
    const supplier=grants.some(g=>g.role==='SUPPLIER_APPROVER'&&g.scope===snapshot.authorityId);
    const own=await db.custodyOperation.findMany({where:{OR:[
      {carrier:org,wallet:actor,agreement:{in:scopes}},...(supplier?[{organization:org,stage:0}]:[])]}});
    const confirmed=await db.managementOperation.findMany({where:{id:{in:own.map(r=>r.id)},state:'CONFIRMED_AND_PROJECTED'}});
    const lots=own.filter(r=>confirmed.some(o=>o.id===r.id)).map(r=>r.lot);
    const history=await db.custodyOperation.findMany({where:{lot:{in:lots}},orderBy:[{lot:'asc'},{sequence:'asc'}]});
    const receipts=await db.managementOperation.findMany({where:{id:{in:history.map(r=>r.id)},state:'CONFIRMED_AND_PROJECTED'}});
    const versions=await db.evidenceVersion.findMany({where:{manifestDigest:{in:history.map(r=>r.manifest)}}});
    return history.flatMap(r=>{
      const receipt=receipts.find(o=>o.id===r.id);
      if(!receipt)return [];
      return [{lot:r.lot,stage:names[r.stage],sequence:r.sequence,carrier:r.carrier,wallet:r.wallet,
        evidenceId:versions.find(v=>v.manifestDigest===r.manifest&&v.agreement===r.agreement)?.id,
        actionable:r.carrier===org&&r.wallet===actor&&scopes.includes(r.agreement),checkpoint:receipt.checkpoint?.toString(),digest:receipt.digest}];
    });
 });
 app.post<{Params:{organization:string};Body:Input}>('/procurement/:organization/delivery/custody',{
  config:{procurementRole:'CARRIER_AGENT'},schema:{body:{type:'object',additionalProperties:false,
  required:['lot','stage','carrier','wallet','evidenceId','sequence'],properties:{lot:uuid,carrier:uuid,evidenceId:uuid,
    stage:{enum:names},sequence:{type:'integer',minimum:0,maximum:2147483646},wallet:{type:'string',pattern:'^0x[0-9a-f]{64}$'}}}}},async(req,reply)=>{
  const input=req.body,stage=names.indexOf(input.stage),org=req.params.organization,actor=req.procurementWallet!,authority=req.procurementAuthority!;
  const pkg=process.env.SUI_TESTNET_FULFILLMENT_PACKAGE_ID;
  if(!pkg||!read)return reply.code(503).send();
  return db.$transaction(async tx=>{
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${input.lot},0))`;
    const dispatch=await tx.deliveryOperation.findFirst({where:{lot:input.lot,stage:'dispatch',observedAt:{not:null}}});
    if(!dispatch)return reply.code(404).send();
    const {agreement,awardId:award,lot,quantities}=dispatch;
    const grant=authority.members.find(g=>g.wallet===actor&&g.role===(stage===0?'SUPPLIER_APPROVER':'CARRIER_AGENT')&&
      g.scope===(stage===0?authority.authorityId:agreement)&&g.generation===authority.generation&&g.status==='accepted'&&g.expiresAt>Date.now()&&(BigInt(g.permissions??0)&1n)===1n);
    if(!grant?.nonce)return reply.code(403).send();
    const plan=await tx.shipmentPlan.findFirstOrThrow({where:{awardId:award,agreement,shipmentId:lot}});
    const rfq=await tx.commercialSelection.findUniqueOrThrow({where:{awardId:award}});
    const {buyer}=await tx.procurementRfq.findUniqueOrThrow({where:{id:rfq.rfqId}});
    if(stage===0&&org!==plan.supplier||[buyer,plan.supplier].includes(input.carrier))return reply.code(403).send();
    const rows=await tx.custodyOperation.findMany({where:{lot},orderBy:{sequence:'desc'}});
    const ops=await tx.managementOperation.findMany({where:{id:{in:rows.map(r=>r.id)}}});
    const latest=rows.find(r=>ops.some(o=>o.id===r.id&&!terminal.includes(o.state)));
    if(latest&&ops.find(o=>o.id===latest.id)?.state!=='CONFIRMED_AND_PROJECTED')return reply.code(409).send();
    if(stage!==0&&(latest?.carrier!==org||latest.wallet!==actor))return reply.code(403).send();
    if(input.sequence!==(latest?latest.sequence+1:0)||!(stage===0?!latest:stage===1?[0,2].includes(latest!.stage):latest!.stage===1))return reply.code(409).send();
    if(stage===2&&input.wallet===actor||[1,3].includes(stage)&&(input.carrier!==org||input.wallet!==actor))return reply.code(409).send();
    const next=await read(input.carrier);
    if(!next||!next.active||next.network!=='sui:testnet'||next.packageId!==authority.packageId||next.organization!==input.carrier||
      next.status!=='finalized'||next.checkpoint!==next.observedHead)return reply.code(409).send();
    const recipient=next.members.find(g=>g.role==='CARRIER_AGENT'&&g.wallet===input.wallet&&g.scope===agreement&&g.status==='accepted'&&g.generation===next.generation&&g.expiresAt>Date.now()&&(BigInt(g.permissions??0)&1n)===1n);
    if(!recipient?.nonce)return reply.code(403).send();
    // Carriers reference the shipment evidence previously disclosed by the assigning party.
    const evidence=await tx.evidenceVersion.findFirst({where:{id:input.evidenceId,awardId:award,agreement}});
    if(!evidence||!(evidence.organization===org||rows.some(r=>r.manifest===evidence.manifestDigest&&ops.some(o=>o.id===r.id&&o.state==='CONFIRMED_AND_PROJECTED'))))return reply.code(403).send();
    const root=await tx.evidenceUpload.findUniqueOrThrow({where:{id:evidence.documentId}});
    if(!root.policyObject||!await tx.managementOperation.count({where:{action:'evidence_record',manifestDigest:evidence.manifestDigest,state:'STEP_CONFIRMED'}}))return reply.code(409).send();
    const id=randomUUID(),t=new Transaction();t.setSender(actor);
    const args=[t.object(agreement),t.pure.vector('u8',bytes(lot)),t.pure.vector('u8',bytes(id))];
    if(stage)args.push(t.pure.u64(input.sequence-1),t.pure.u8(stage));
    args.push(t.object(authority.authorityId),t.pure.u64(grant.nonce),t.object(next.authorityId),t.pure.address(input.wallet),t.pure.u64(recipient.nonce),
      t.object(root.policyObject),t.pure.u64(evidence.version),t.pure.vector('u8',Buffer.from(evidence.manifestDigest.slice(7),'hex')),t.object.clock());
    t.moveCall({target:pkg+'::custody::'+(stage?'attest':'assign'),arguments:args});
    await tx.managementOperation.create({data:{id,organization:org,wallet:actor,authorityId:authority.authorityId,generation:authority.generation,action:'custody_attest',
      state:'UNSIGNED',transaction:await t.toJSON(),scanCheckpoint:BigInt(authority.checkpoint)}});
    await tx.custodyOperation.create({data:{id,lot,award,agreement,sequence:input.sequence,stage,organization:org,authority:authority.authorityId,actor,
      carrier:input.carrier,carrierAuthority:next.authorityId,wallet:input.wallet,document:root.policyObject,version:evidence.version,manifest:evidence.manifestDigest,quantities}});
    return {operationId:id,wallet:actor,state:'UNSIGNED'};
  });
 });
}

export function custodyReceipt(row:CustodyOperation,events:DeliveryEvent[]){
 const matches=events.filter(e=>e.contents.type.repr===process.env.SUI_TESTNET_FULFILLMENT_PACKAGE_ID+'::custody::Observation');
 if(matches.length!==1)return false;
 const e=matches[0]!,v=e.contents.json;
 return e.sender.address===row.actor&&v.actor===row.actor&&v.agreement===row.agreement&&v.organization===row.authority&&v.carrier===row.carrierAuthority&&
   v.wallet===row.wallet&&v.event===bytes(row.id).toString('base64')&&v.lot===bytes(row.lot).toString('base64')&&v.stage===row.stage&&
   v.sequence===String(row.sequence)&&v.document===row.document&&v.version===String(row.version)&&v.manifest===Buffer.from(row.manifest.slice(7),'hex').toString('base64')&&
   JSON.stringify(v.quantities)===JSON.stringify(row.quantities);
}
