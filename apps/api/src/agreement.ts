import {verifyAwardPanel} from './arbitrator.js';
import {createHash,randomUUID} from 'node:crypto';
import {Transaction} from '@mysten/sui/transactions';
import {bcs} from '@mysten/sui/bcs';
import type {Prisma,ManagementOperation} from '@prisma/client';
import {canonical,commercialDigest,parseCommercialTerms,ratifiedPanel} from './commercial.js';
import {evaluateQualification,type ProcurementEvidenceReader} from './qualification.js';
import type {AuthorityReader} from './organization.js';

export async function selectedCommercial(tx:Prisma.TransactionClient,rfqId:string,digest:string){
  const selection=await tx.commercialSelection.findFirstOrThrow({where:{rfqId,manifestDigest:digest}});
  const bytes=Buffer.from(selection.canonicalBytes).toString('utf8');
  const manifest=JSON.parse(bytes);
  const quote=await tx.procurementQuote.findUniqueOrThrow({where:{rfqId_supplier_version:{rfqId,supplier:selection.supplier,version:selection.version}}});
  const rfq=await tx.procurementRfq.findUniqueOrThrow({where:{id:rfqId}});
  if((manifest.agreementId??rfqId)!==selection.awardId||commercialDigest(bytes)!==digest||canonical(manifest)!==bytes||manifest.rfqId!==rfqId||manifest.buyerOrg!==rfq.buyer||
    manifest.supplierOrg!==quote.supplier||manifest.selectedQuote.id!==rfqId+'/'+quote.supplier||
    manifest.selectedQuote.version!==quote.version||manifest.selectedQuote.digest!==quote.digest||selection.quoteDigest!==quote.digest)
    throw Error('Selected quotation binding changed');
  const terms=parseCommercialTerms(canonical(manifest.terms),quote.totalMist.toFixed());
  return {manifest,terms,quote,rfq};
}
export function typedCommitment(buyer:string,supplier:string,award:Buffer,total:string,digest:string){
  const amount=Buffer.alloc(8);amount.writeBigUInt64LE(BigInt(total));
  return createHash('sha256').update('suiprocure.ratification.v1:SUI:9\n').update(Buffer.from(buyer.slice(2),'hex'))
    .update(Buffer.from(supplier.slice(2),'hex')).update(award).update(amount).update(Buffer.from(digest,'hex')).digest('hex');
}
export async function agreementTransaction(tx:Prisma.TransactionClient,rfqId:string,digest:string,side:'buyer'|'supplier',
  organization:string,wallet:string,read:AuthorityReader|undefined,evidence:ProcurementEvidenceReader|undefined){
  const {manifest,terms,quote,rfq}=await selectedCommercial(tx,rfqId,digest);
  const pkg=process.env.SUI_TESTNET_APPROVED_V2_PACKAGE_ID;
  if(!pkg||!/^0x[0-9a-f]{64}$/.test(pkg)||!read||quote.expiresAt.getTime()<=Date.now()||
    organization!==(side==='buyer'?rfq.buyer:quote.supplier))throw Error('Agreement unavailable');
  const qualification=await evaluateQualification({buyer:rfq.buyer,supplier:quote.supplier,rfqId},terms.totalMist,evidence);
  if(qualification.status!=='ELIGIBLE'||qualification.evidenceId!==manifest.qualificationEvidenceId)throw Error('Qualification changed');
  const [buyer,supplier]=await Promise.all([read(rfq.buyer),read(quote.supplier)]);
  if(!buyer||!supplier||buyer.organization!==rfq.buyer||supplier.organization!==quote.supplier||
    [buyer,supplier].some(s=>!s.active||s.network!=='sui:testnet'||s.packageId!==process.env.SUI_TESTNET_PACKAGE_ID||
      s.status!=='finalized'||s.checkpoint!==s.observedHead))throw Error('Authority unavailable');
  const actor=side==='buyer'?buyer:supplier;
  const grant=actor.members.find(g=>g.wallet===wallet&&g.generation===actor.generation&&g.scope===actor.authorityId&&
    g.role===(side==='buyer'?'BUYER_APPROVER':'SUPPLIER_APPROVER')&&g.status==='accepted'&&g.expiresAt>Date.now()&&(BigInt(g.permissions??0)&2n)===2n);
  if(!grant?.nonce)throw Error('Ratification permission required');
  const action=side==='buyer'?'agreement_ratify':'agreement_propose';
  const transaction=new Transaction();transaction.setSender(wallet);
  const award=Buffer.from((manifest.agreementId??rfqId).replaceAll('-',''),'hex');
  const args=[transaction.object(buyer.authorityId),transaction.object(supplier.authorityId),transaction.pure.u64(grant.nonce),
    transaction.pure.vector('u8',Buffer.from(digest,'hex')),transaction.pure.vector('u8',award),transaction.pure.u64(terms.totalMist)];
  if(side==='buyer'){
    const proposal=await tx.managementOperation.findFirstOrThrow({where:{rfqId,manifestDigest:digest,action:'agreement_propose',state:'STEP_CONFIRMED'}});
    if(proposal.wallet===wallet)throw Error('Independent signer required');
    args.unshift(transaction.object(proposal.authorityId));
  }else args.push(transaction.pure.u64(quote.expiresAt.getTime()));
  const panel = ratifiedPanel(terms);
  if (panel) {
    if (panel.trust !== process.env.SUI_TESTNET_ARBITRATOR_TRUST_ID) throw Error('Untrusted arbitrator registry');
    await verifyAwardPanel(panel.trust,panel.wallets,award,buyer,supplier);
    args.push(transaction.object(panel.trust), transaction.pure.vector('address', panel.wallets),
      transaction.pure.u64(panel.exchangeMs));
  }
  const method = (side === 'buyer' ? 'ratify' : 'propose') + (panel ? '_with_panel' : '');
  transaction.moveCall({target:pkg+'::terms::'+method,arguments:[...args,transaction.object.clock()]});
  return {id:randomUUID(),action,organization,wallet,authorityId:actor.authorityId,generation:actor.generation,state:'UNSIGNED',
    scanCheckpoint:BigInt(actor.checkpoint),transaction:await transaction.toJSON(),rfqId,manifestDigest:digest};
}

const fields={id:bcs.Address,award:bcs.vector(bcs.u8()),amount_mist:bcs.u64(),commitment:bcs.vector(bcs.u8()),
  buyer:bcs.Address,supplier:bcs.Address,digest:bcs.vector(bcs.u8())};
const proposalLayout=bcs.struct('Proposal',{...fields,expires_ms:bcs.u64(),supplier_signer:bcs.Address,supplier_grant:bcs.u64()});
export const agreementLayout=bcs.struct('Agreement',{...fields,supplier_signer:bcs.Address,buyer_signer:bcs.Address,ratified_ms:bcs.u64()});
type Output={address:string;asMoveObject?:{contents:{type:{repr:string};bcs:string}}};
export async function verifiedAgreement(tx:Prisma.TransactionClient,op:ManagementOperation,outputs:(Output|null)[]){
  const {manifest,terms,quote}=await selectedCommercial(tx,op.rfqId!,op.manifestDigest!);
  const proposal=op.action==='agreement_propose';
  const prepared=Transaction.from(op.transaction).getData();
  const call=prepared.commands[0]?.MoveCall;
  if(!call||call.package!==process.env.SUI_TESTNET_APPROVED_V2_PACKAGE_ID)return;
  const panel = ratifiedPanel(terms);
  const method = (proposal ? 'propose' : 'ratify') + (panel ? '_with_panel' : '');
  if (call.module !== 'terms' || call.function !== method) return;
  if (panel) {
    const [trust, wallets, duration] = call.arguments.slice(-4, -1);
    if (trust?.$kind !== 'Input' || wallets?.$kind !== 'Input' || duration?.$kind !== 'Input' ||
        prepared.inputs[trust.Input]?.UnresolvedObject?.objectId !== panel.trust ||
        prepared.inputs[wallets.Input]?.Pure?.bytes !== bcs.vector(bcs.Address).serialize(panel.wallets).toBase64() ||
        prepared.inputs[duration.Input]?.Pure?.bytes !== bcs.u64().serialize(panel.exchangeMs).toBase64()) return;
  }
  const output=outputs.find(o=>o?.asMoveObject?.contents.type.repr===call.package+'::terms::'+(proposal?'Proposal':'Agreement'));
  if(!output?.asMoveObject)return;
  const bytes=output.asMoveObject.contents.bcs;
  const record=proposal?proposalLayout.fromBase64(bytes):agreementLayout.fromBase64(bytes);
  const buyer=prepared.inputs[0]?.UnresolvedObject?.objectId;
  const supplier=prepared.inputs[1]?.UnresolvedObject?.objectId;
  const award=Buffer.from((manifest.agreementId??op.rfqId).replaceAll('-',''),'hex');
  if(!buyer||!supplier||record.id!==output.address||record.buyer!==buyer||record.supplier!==supplier||
    record.amount_mist!==terms.totalMist||Buffer.from(record.digest).toString('hex')!==op.manifestDigest||
    !Buffer.from(record.award).equals(award)||Buffer.from(record.commitment).toString('hex')!==
      typedCommitment(buyer,supplier,award,terms.totalMist,op.manifestDigest!))return;
  if('buyer_signer' in record){
    const prior=await tx.managementOperation.findFirst({where:{rfqId:op.rfqId,manifestDigest:op.manifestDigest,state:'STEP_CONFIRMED',action:'agreement_propose'}});
    if(!prior||prior.wallet!==record.supplier_signer||record.buyer_signer!==op.wallet||
      !prepared.inputs.some(i=>i.UnresolvedObject?.objectId===prior.authorityId))return;
  }else if(record.supplier_signer!==op.wallet||record.expires_ms!==String(quote.expiresAt.getTime())||
    prepared.inputs[2]?.Pure?.bytes!==bcs.u64().serialize(record.supplier_grant).toBase64())return;
  return output.address;
}

const byteVector=bcs.vector(bcs.u8());
const fulfillmentLayout=bcs.struct('FulfillmentTerms',{
  agreement:bcs.Address,award:byteVector,commercial:byteVector,lines:bcs.vector(byteVector),units:bcs.vector(byteVector),
  limits:bcs.vector(bcs.u64()),partial:bcs.bool(),delivery_start:bcs.u64(),delivery_end:bcs.u64(),
  inspection_ms:bcs.u64(),challenge_ms:bcs.u64(),location:byteVector,inspection:byteVector,acceptance:byteVector
});

async function fulfillmentSchedule(tx:Prisma.TransactionClient,operation:ManagementOperation){
  if(operation.action!=='agreement_ratify'||operation.state!=='CONFIRMED_AND_PROJECTED'||!operation.rfqId||!operation.manifestDigest)
    throw Error('Finalized agreement required');
  const {manifest,terms}=await selectedCommercial(tx,operation.rfqId,operation.manifestDigest);
  const prepared=Transaction.from(operation.transaction).getData();
  const buyer=prepared.inputs[0]?.UnresolvedObject?.objectId;
  const supplier=prepared.inputs[1]?.UnresolvedObject?.objectId;
  if(!buyer||!supplier)throw Error('Missing ratification parties');
  const award=Buffer.from((manifest.agreementId??operation.rfqId).replaceAll('-',''),'hex');
  const commercial=typedCommitment(buyer,supplier,award,terms.totalMist,operation.manifestDigest);
  const lines=terms.lines as {lineId:string;unitCode:string;quantity:string}[];
  const schedule={agreement:operation.authorityId,award,commercial:Buffer.from(commercial,'hex'),
    lines:lines.map(line=>Buffer.from(line.lineId)),units:lines.map(line=>Buffer.from(line.unitCode)),limits:lines.map(line=>line.quantity),
    partial:terms.partialShipmentsAllowed,delivery_start:terms.deliveryStartMs,delivery_end:terms.deliveryEndMs,
    inspection_ms:terms.inspectionWindowMs,challenge_ms:terms.challengeWindowMs,location:Buffer.from(terms.deliveryLocationCommitment.slice(7),'hex'),
    inspection:Buffer.from(terms.inspectionPolicyDigest.slice(7),'hex'),acceptance:Buffer.from(terms.acceptancePolicyDigest.slice(7),'hex')};
  const digest=createHash('sha256').update('suiprocure.fulfillment.v1\n').update(fulfillmentLayout.serialize(schedule).toBytes()).digest('hex');
  return {schedule,digest,buyer,supplier,manifest};
}

export async function fulfillmentReview(tx:Prisma.TransactionClient,operation:ManagementOperation){
  return (await fulfillmentSchedule(tx,operation)).digest;
}
export async function fulfillmentTransaction(db:Prisma.TransactionClient,rfqId:string,manifestDigest:string,
  side:'buyer'|'supplier',organization:string,wallet:string,read:AuthorityReader|undefined,releasedTemplate?:string){
  const pkg=process.env.SUI_TESTNET_FULFILLMENT_PACKAGE_ID;
  if(!pkg||!/^0x[0-9a-f]{64}$/.test(pkg))throw Error('Fulfillment package unavailable');
  const agreement=await db.managementOperation.findFirstOrThrow({where:{rfqId,manifestDigest,action:'agreement_ratify',state:'CONFIRMED_AND_PROJECTED'}});
  const {schedule:s,digest,buyer,supplier,manifest}=await fulfillmentSchedule(db,agreement);
  if(organization!==(side==='buyer'?manifest.buyerOrg:manifest.supplierOrg))throw Error('Party mismatch');
  const actor=await read?.(organization);
  if(!actor||actor.organization!==organization||actor.authorityId!==(side==='buyer'?buyer:supplier)||!actor.active||
    actor.status!=='finalized'||actor.checkpoint!==actor.observedHead||actor.network!=='sui:testnet'||actor.packageId!==process.env.SUI_TESTNET_PACKAGE_ID)throw Error('Authority unavailable');
  const grant=actor.members.find(g=>g.wallet===wallet&&g.generation===actor.generation&&g.scope===actor.authorityId&&
    g.role===(side==='buyer'?'BUYER_APPROVER':'SUPPLIER_APPROVER')&&g.status==='accepted'&&g.expiresAt>Date.now()&&(BigInt(g.permissions??0)&2n)===2n);
  if(!grant?.nonce)throw Error('Ratification grant required');
  const t=new Transaction();t.setSender(wallet);
  if(side==='supplier'){
    const previous=releasedTemplate?Transaction.from(releasedTemplate).getData().inputs[14]?.Pure:undefined;
    const expires=previous?Number(bcs.u64().fromBase64(previous.bytes)):Math.min(grant.expiresAt,Number(s.delivery_end));
    if(expires>grant.expiresAt||expires>Number(s.delivery_end))throw Error('Proposal expiry exceeds authority');
    if(expires<=Date.now())throw Error('Delivery schedule expired');
    t.moveCall({target:pkg+'::terms::propose_fulfillment',arguments:[t.object(s.agreement),t.object(supplier),t.pure.u64(grant.nonce),
      t.pure(bcs.vector(byteVector).serialize(s.lines)),t.pure(bcs.vector(byteVector).serialize(s.units)),t.pure.vector('u64',s.limits),
      t.pure.bool(s.partial),t.pure.u64(s.delivery_start),t.pure.u64(s.delivery_end),t.pure.u64(s.inspection_ms),t.pure.u64(s.challenge_ms),
      t.pure.vector('u8',s.location),t.pure.vector('u8',s.inspection),t.pure.vector('u8',s.acceptance),t.pure.u64(expires),t.object.clock()]});
  }else{
    const proposal=await db.managementOperation.findFirstOrThrow({where:{rfqId,manifestDigest,action:'fulfillment_propose',state:'STEP_CONFIRMED'}});
    if(proposal.wallet===wallet)throw Error('Independent signer required');
    t.moveCall({target:pkg+'::terms::ratify_fulfillment',arguments:[t.object(s.agreement),t.object(proposal.authorityId),
      t.object(buyer),t.object(supplier),t.pure.u64(grant.nonce),t.pure.vector('u8',Buffer.from(digest,'hex')),t.object.clock()]});
  }
  return {id:randomUUID(),rfqId,manifestDigest,organization,wallet,authorityId:actor.authorityId,generation:actor.generation,
    action:side==='buyer'?'fulfillment_ratify':'fulfillment_propose',transaction:await t.toJSON(),state:'UNSIGNED',scanCheckpoint:BigInt(actor.checkpoint)};
}

const fulfillmentProposal=bcs.struct('FulfillmentProposal',{id:bcs.Address,terms:fulfillmentLayout,digest:byteVector,signer:bcs.Address,nonce:bcs.u64(),expires:bcs.u64()});
const fulfillmentField=bcs.struct('Field',{id:bcs.Address,name:bcs.struct('FulfillmentKey',{dummy_field:bcs.bool()}),
  value:bcs.struct('FulfillmentLedger',{terms:fulfillmentLayout,digest:byteVector,allocated:bcs.vector(bcs.u64())})});
export async function verifiedFulfillment(db:Prisma.TransactionClient,op:ManagementOperation,outputs:(Output|null)[]){
  const agreement=await db.managementOperation.findFirstOrThrow({where:{rfqId:op.rfqId,manifestDigest:op.manifestDigest,action:'agreement_ratify',state:'CONFIRMED_AND_PROJECTED'}});
  const {schedule,digest}=await fulfillmentSchedule(db,agreement);
  const data=Transaction.from(op.transaction).getData();
  const call=data.commands[0]?.MoveCall;
  const pkg=process.env.SUI_TESTNET_FULFILLMENT_PACKAGE_ID;
  if(!pkg||call?.package!==pkg||data.sender!==op.wallet)return;
  const proposal=op.action==='fulfillment_propose';
  const type=proposal?pkg+'::terms::FulfillmentProposal':'0x2::dynamic_field::Field<'+pkg+'::terms::FulfillmentKey,'+pkg+'::terms::FulfillmentLedger>';
  for(const o of outputs){
    if(!o?.asMoveObject||o.asMoveObject.contents.type.repr.replaceAll(' ','')!==type)continue;
    const bytes=o.asMoveObject.contents.bcs;
    const entry=proposal?fulfillmentProposal.fromBase64(bytes):fulfillmentField.fromBase64(bytes);
    const value='value' in entry?entry.value:entry;
    if(entry.id!==o.address||Buffer.from(value.digest).toString('hex')!==digest||
      fulfillmentLayout.serialize(value.terms).toHex()!==fulfillmentLayout.serialize(schedule).toHex())continue;
    if('signer' in value&&(value.signer!==op.wallet||data.inputs[2]?.Pure?.bytes!==bcs.u64().serialize(value.nonce).toBase64()))continue;
    if('allocated' in value&&(value.allocated.length!==schedule.lines.length||value.allocated.some(q=>q!=='0')))continue;
    return o.address;
  }
}
