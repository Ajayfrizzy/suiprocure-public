import {amendmentReceipt} from './amendments.js';
import {custodyReceipt} from './custody.js';
import {declarationReceipt} from './declarations.js';
import {caseObservation} from './dispute.js';
import {verifyCandidate} from './arbitrator.js';
import {escrowType,verifiedFinance} from './finance.js';
import {deliveryObservation,type DeliveryEvent} from './delivery.js';
import {verifyStorage} from './storage.js';
import {readRatificationLimit} from './ratificationLimit.js';
import {verifiedAgreement,verifiedFulfillment} from './agreement.js';
import {bcs} from '@mysten/sui/bcs';
import {registrationTrust,requestLayout} from './registration.js';
import { isDeepStrictEqual } from 'node:util';
import { SuiGraphQLClient } from '@mysten/sui/graphql';
import { Transaction, TransactionDataBuilder } from '@mysten/sui/transactions';
import type { ManagementOperation, PrismaClient } from '@prisma/client';
import type { AuthorityReader } from './organization.js';

const client = new SuiGraphQLClient({network:'testnet',url:'https://graphql.testnet.sui.io/graphql'});
export function matchesTransaction(prepared:string,bytes:string,digest:string,ownedBlobId?:string) {
  const input = Buffer.from(bytes,'base64');
  if (TransactionDataBuilder.getDigestFromBytes(input)!==digest) return false;
  const expected = Transaction.from(prepared).getData();
  const actual = Transaction.from(input).getData();
  if (expected.sender !== actual.sender || expected.inputs.length !== actual.inputs.length ||
    !isDeepStrictEqual(expected.commands,actual.commands)) return false;
  return expected.inputs.every((item,index)=>{
    const resolved = actual.inputs[index];
    if (item.UnresolvedObject) {
      const expected=item.UnresolvedObject;
      const owned=resolved?.Object?.ImmOrOwnedObject;
      if(owned && owned.objectId===ownedBlobId && expected.objectId===ownedBlobId){
        return expected.initialSharedVersion==null &&
          (expected.version==null || String(expected.version)===String(owned.version)) &&
          (expected.digest==null || expected.digest===owned.digest);
      }
      return expected.objectId === resolved?.Object?.SharedObject?.objectId;
    }
    const shared=item.Object?.SharedObject;
    if(shared){
      const ref=resolved?.Object?.SharedObject;
      return !!ref && shared.objectId===ref.objectId && shared.mutable===ref.mutable &&
        String(shared.initialSharedVersion)===String(ref.initialSharedVersion);
    }
    return isDeepStrictEqual(item,resolved);
  });
}

type Receipt = {genesis:{digest:string};transaction:null|{transactionBcs:string;effects:null|{
  events?:{nodes:DeliveryEvent[]};status:string;checkpoint:{sequenceNumber:number};objectChanges:{nodes:{outputState:null|{address:string;version:number;asMoveObject?:{contents:{type:{repr:string};bcs:string}}}}[]}
}}};
export async function reconcileOperation(db:PrismaClient,op:ManagementOperation,read:AuthorityReader,genesis:string,provider = client) {
  const ownedStorage=op.action==='storage_certify'||op.action==='storage_renew';
  const recheck=ownedStorage&&op.state==='REJECTED';
  if (!op.digest || (op.state !== 'PENDING' && !recheck)) return op.state;
  const reply = await provider.query<Receipt>({query:`query($digest:String!){ genesis:checkpoint(sequenceNumber:0){digest}
    transaction(digest:$digest){transactionBcs effects{status ${(op.action.startsWith('amendment_')||op.action.startsWith('finance_')||op.action==='custody_attest'||op.action.startsWith('delivery_')||op.action.startsWith('dispute_'))?'events(first: 10){nodes{sender{address} contents{type{repr} json}}}':''} checkpoint{sequenceNumber} objectChanges(first:50){
      nodes{outputState{address version asMoveObject{contents{type{repr} bcs}}}}}}}}`,variables:{digest:op.digest},signal:AbortSignal.timeout(5000)});
  if (reply.errors?.length || reply.data?.genesis.digest !== genesis) throw new Error('Receipt unavailable');
  const tx = reply.data.transaction;
  if (!tx?.effects?.checkpoint) return 'PENDING';
  const cp = tx.effects.checkpoint.sequenceNumber;
  if (!Number.isSafeInteger(cp) || cp < 0) throw new Error('Invalid checkpoint');
  let dispute:Awaited<ReturnType<typeof caseObservation>>;
  let amendment:ReturnType<typeof amendmentReceipt>;
  let financial:Awaited<ReturnType<typeof verifiedFinance>>;
  let observedAt:bigint|undefined;
  let state:string;
  let storageUpdate:{objectId:string;endEpoch:number}|undefined;
  let registrationObject:string|undefined;
  const storedBlob=ownedStorage?await db.evidenceStorage.findUniqueOrThrow({
    where:op.action==='storage_certify'?{certifyId:op.id}:{renewId:op.id},select:{objectId:true}
  }):null;
  if (!matchesTransaction(op.transaction,tx.transactionBcs,op.digest,storedBlob?.objectId??undefined)) state = 'REJECTED';
  else if (tx.effects.status === 'FAILURE') state = 'FAILED';
  else if(op.action==='panel_declaration'){
    if(tx.effects.status!=='SUCCESS'||!await declarationReceipt(op,cp,provider))return 'PENDING';
    state='STEP_CONFIRMED';
  }
  else if(op.action.startsWith('arbitrator_')){
    if(tx.effects.status!=='SUCCESS')return 'PENDING';
    registrationObject=await verifyCandidate(op,tx.effects.objectChanges.nodes.map(c=>c.outputState),cp,provider);
    if(!registrationObject)return 'PENDING';
    state='STEP_CONFIRMED';
  }
  else if(op.action.startsWith('dispute_')){
    if(tx.effects.status!=='SUCCESS')return 'PENDING';
    dispute=await caseObservation(db,op,tx.effects.objectChanges.nodes.map(n=>n.outputState),tx.effects.events?.nodes??[]);
    if(!dispute)return 'PENDING';
    state='CONFIRMED_AND_PROJECTED';
  }
  else if(op.action.startsWith('amendment_')){
    const row=await db.amendmentOperation.findUniqueOrThrow({where:{id:op.id}});
    amendment=amendmentReceipt(row,op.wallet,tx.effects.events?.nodes??[],process.env.SUI_TESTNET_ESCROW_PACKAGE_ID!);
    if(tx.effects.status!=='SUCCESS'||!amendment)return 'PENDING';
    if(row.stage==='activate'){
      const t=row.terms as {escrow:string;agreement:string};
      const output=tx.effects.objectChanges.nodes.find(c=>c.outputState?.address===t.escrow)?.outputState?.asMoveObject?.contents;
      if(output?.type.repr!==process.env.SUI_TESTNET_ESCROW_PACKAGE_ID+'::escrow::Escrow')return 'PENDING';
      const vault=escrowType.fromBase64(output.bcs),b=amendment.balances;
      if(vault.id!==t.escrow||vault.schedule.agreement!==t.agreement||vault.closed||vault.principal!==b.principal||
        vault.paid!==b.paid||vault.refunded!==b.refunded||vault.funds!==b.locked)return 'PENDING';
    }
    state='CONFIRMED_AND_PROJECTED';
  }
  else if(op.action.startsWith('finance_')){
    if(tx.effects.status!=='SUCCESS')return 'PENDING';
    financial=await verifiedFinance(db,op.id,op.wallet,tx.effects.objectChanges.nodes.map(c=>c.outputState),tx.effects.events?.nodes);
    if(!financial)return 'PENDING';
    state='CONFIRMED_AND_PROJECTED';
  }
  else if(op.action==='custody_attest'){
    const row=await db.custodyOperation.findUniqueOrThrow({where:{id:op.id}});
    if(tx.effects.status!=='SUCCESS'||!custodyReceipt(row,tx.effects.events?.nodes??[]))return 'PENDING';
    state='CONFIRMED_AND_PROJECTED';
  }
  else if(op.action.startsWith('delivery_')){
    if(tx.effects.status!=='SUCCESS')return 'PENDING';
    observedAt=await deliveryObservation(db,op.id,op.wallet,tx.effects.events?.nodes??[]);
    if(observedAt===undefined)return 'PENDING';
    state='CONFIRMED_AND_PROJECTED';
  }
  else if(op.action==='storage_purchase'||op.action==='storage_certify'||op.action==='storage_renew'){
    if(tx.effects.status!=='SUCCESS')return 'PENDING';
    const certifying=op.action!=='storage_purchase';
    const storage=await db.evidenceStorage.findUniqueOrThrow({where:op.action==='storage_renew'?{renewId:op.id}:certifying?{certifyId:op.id}:{registerId:op.id}});
    storageUpdate=await verifyStorage(storage,certifying,tx.effects.objectChanges.nodes.map(c=>c.outputState));
    if(!storageUpdate||(op.action==='storage_renew'&&storageUpdate.endEpoch!==storage.targetEpoch))return 'PENDING';
    state='STEP_CONFIRMED';
  }
  else if(op.action==='evidence_create'||op.action==='evidence_record'||op.action==='evidence_permission'){
    if(tx.effects.status!=='SUCCESS')return 'PENDING';
    const version=op.action!=='evidence_create'?await db.evidenceVersion.findUniqueOrThrow({where:{manifestDigest:op.manifestDigest!}}):null;
    const upload=await db.evidenceUpload.findUniqueOrThrow({where:version?{id:version.documentId}:{operationId:op.id}});
    const pkg=process.env.SUI_TESTNET_EVIDENCE_PACKAGE_ID;
    const result=tx.effects.objectChanges.nodes.map(n=>n.outputState).find(o=>pkg&&o?.asMoveObject?.contents.type.repr===pkg+'::evidence::Document');
    if(!result?.asMoveObject)return 'PENDING';
    const layout=bcs.struct('Document',{id:bcs.Address,agreement:bcs.Address,owner:bcs.Address,owner_role:bcs.u8(),version:bcs.u64(),
      manifest:bcs.vector(bcs.u8()),context_digest:bcs.vector(bcs.u8()),access:bcs.struct('Table',{id:bcs.Address,size:bcs.u64()})});
    const doc=layout.fromBase64(result.asMoveObject.contents.bcs);
    if(doc.id!==result.address||doc.agreement!==upload.agreement||doc.owner!==op.authorityId)return 'PENDING';
    if(version&&op.action==='evidence_permission'){
      if(result.address!==upload.policyObject||doc.version!==String(version.version)||Buffer.from(doc.manifest).toString('hex')!==version.manifestDigest.slice(7))return 'PENDING';
    }else if(version){
      const data=Transaction.from(op.transaction).getData();
      const call=data.commands.at(-1)?.MoveCall;
      const argument=call?.arguments[5];
      const context=argument?.$kind==='Input'?data.inputs[argument.Input]?.Pure:undefined;
      if(!context||result.address!==upload.policyObject||doc.version!==String(version.version)||
        Buffer.from(doc.manifest).toString('hex')!==version.manifestDigest.slice(7)||
        !Buffer.from(doc.context_digest).equals(Buffer.from(bcs.vector(bcs.u8()).fromBase64(context.bytes))))return 'PENDING';
    }else{
      if(doc.version!=='0'||doc.manifest.length||doc.context_digest.length||doc.access.size!=='0')return 'PENDING';
      registrationObject=result.address;
    }
    state='STEP_CONFIRMED';
  }
  else if(op.rfqId){
    if(tx.effects.status!=='SUCCESS')return 'PENDING';
    registrationObject=await (op.action.startsWith('fulfillment_')?verifiedFulfillment:verifiedAgreement)(db,op,tx.effects.objectChanges.nodes.map(c=>c.outputState));
    if(!registrationObject)return 'PENDING';
    state=op.action.endsWith('_propose')?'STEP_CONFIRMED':'CONFIRMED_AND_PROJECTED';
  }
  else if(op.action.startsWith('registration_')) {
    const trust=registrationTrust(process.env);
    if(tx.effects.status!=='SUCCESS')return 'PENDING';
    const outputs=tx.effects.objectChanges.nodes.map(change=>change.outputState);
    if(op.action==='registration_complete'){
      const snapshot=await read(op.organization);
      if(!snapshot || snapshot.status!=='finalized' || snapshot.controller!==op.wallet ||
        BigInt(snapshot.checkpoint)<BigInt(cp) || !outputs.some(o=>o?.address===snapshot.authorityId &&
        o.asMoveObject?.contents.type.repr===trust.packageId+'::organization::Authority'))return 'PENDING';
      registrationObject=snapshot.authorityId;
      state='CONFIRMED_AND_PROJECTED';
    }else{
      const result=outputs.find(o=>o?.asMoveObject?.contents.type.repr===trust.packageId+'::organization::DevelopmentRequest');
      if(!result?.asMoveObject)return 'PENDING';
      const r=requestLayout.fromBase64(result.asMoveObject.contents.bcs);
      if(op.action==='registration_request'){
        const inputs=Transaction.from(op.transaction).getData().inputs;
        const expected=[bcs.vector(bcs.u8()).serialize(r.organization),bcs.vector(bcs.u8()).serialize(r.commitment),
          bcs.vector(bcs.Address).serialize(r.guardians),bcs.vector(bcs.vector(bcs.u8())).serialize(r.people),
          bcs.vector(bcs.u8()).serialize(r.guardian_policy_digest),bcs.vector(bcs.u8()).serialize(r.nonce),bcs.u64().serialize(r.expires_ms)];
        if(!expected.every((field,i)=>field.toBase64()===inputs[i+1]?.Pure?.bytes))return 'PENDING';
      }
      if(r.registry!==trust.registry || r.version!==op.generation || r.id!==result.address ||
        Buffer.from(r.organization).toString('hex')!==op.organization.replaceAll('-','') ||
        (op.action==='registration_request' ? r.controller!==op.wallet : r.id!==op.authorityId) ||
        (op.action==='registration_registrar' && !r.registrar_signed) ||
        (op.action==='registration_verifier' && !(r.registrar_signed && r.verifier_signed)))return 'PENDING';
      registrationObject=result.address;
      state='STEP_CONFIRMED';
    }
  }
  else {
    const output = tx.effects.objectChanges.nodes.find(change=>change.outputState?.address===op.authorityId)?.outputState;
    if (tx.effects.status !== 'SUCCESS' || !output || !Number.isSafeInteger(output.version)) return 'PENDING';
    const snapshot = await read(op.organization);
    if (!snapshot || snapshot.status !== 'finalized' || snapshot.authorityId !== op.authorityId ||
        BigInt(snapshot.checkpoint)<BigInt(cp) || !('version' in snapshot) ||
        typeof snapshot.version !== 'number' || snapshot.version < output.version) return 'PENDING';
    if(op.action==='authorize_ratification'||op.action==='revoke_ratification'){
      const data=Transaction.from(op.transaction).getData();
      const call=data.commands[1]?.MoveCall;
      if(call?.package!==process.env.SUI_TESTNET_APPROVED_V2_PACKAGE_ID||call?.module!=='organization'||call.function!==op.action)return 'PENDING';
      const pure=(index:number)=>{
        const input=call.arguments[index];
        const arg=input?.$kind==="Input"?input.Input:undefined;
        const bytes=arg===undefined?undefined:data.inputs[arg]?.Pure?.bytes;
        if(!bytes)throw Error('Missing ratification input');
        return bytes;
      };
      const nonce=bcs.u64().fromBase64(pure(1));
      const award=Buffer.from(bcs.vector(bcs.u8()).fromBase64(pure(2))).toString('hex');
      const result=await readRatificationLimit({...snapshot,checkpoint:String(cp),observedHead:String(cp)},nonce,award,provider);
      if(op.action==='revoke_ratification'?result.state!=='ABSENT':
        result.limitMist!==bcs.u64().fromBase64(pure(3))||result.expiresMs!==bcs.u64().fromBase64(pure(4)))return 'PENDING';
    }
    state = 'CONFIRMED_AND_PROJECTED';
  }
  if(recheck&&state!=='STEP_CONFIRMED')return op.state;
  await db.$transaction(async t=>{
    const updated = await t.managementOperation.updateMany({where:{id:op.id,state:op.state,digest:op.digest},
      data:{state,checkpoint:BigInt(cp),...(registrationObject?{authorityId:registrationObject}:{})}});
    if(updated.count&&op.action==='evidence_permission'&&state==='STEP_CONFIRMED')await t.evidencePermission.update({
      where:{operationId:op.id},data:{confirmed:true}});
    if(updated.count&&dispute)await t.disputeOperation.update({where:{id:op.id},data:{checkpoint:BigInt(cp),caseId:dispute.id,observation:dispute}});
    if(updated.count&&dispute&&'balances' in dispute&&dispute.balances){
      const row=await t.disputeOperation.findUniqueOrThrow({where:{id:op.id}});
      const fund=await t.financialOperation.findFirstOrThrow({where:{award:row.award,stage:'fund',objectId:row.escrow,checkpoint:{not:null}}});
      await t.financialOperation.create({data:{...fund,id:op.id,stage:'dispute_settle',lot:row.lot,...dispute.balances,principal:String(BigInt(dispute.balances.locked)+BigInt(dispute.balances.paid)+BigInt(dispute.balances.refunded)),checkpoint:BigInt(cp)}});
    }
    if(updated.count&&amendment)await t.amendmentOperation.update({where:{id:op.id},data:{...amendment,checkpoint:BigInt(cp)}});
    if(updated.count&&financial)await t.financialOperation.update({where:{id:op.id},data:{...financial,checkpoint:BigInt(cp)}});
    if(updated.count&&observedAt!==undefined)await t.deliveryOperation.update({where:{id:op.id},data:{observedAt}});
    if(updated.count&&storageUpdate)await t.evidenceStorage.update({where:op.action==='storage_purchase'?{registerId:op.id}:op.action==='storage_renew'?{renewId:op.id}:{certifyId:op.id},
      data:{...storageUpdate,checkedAt:null,...(op.action==='storage_certify'?{certifiedAt:BigInt(cp)}:{})}});
    if(updated.count&&op.action==='evidence_create'&&registrationObject)await t.evidenceUpload.update({
      where:{operationId:op.id},data:{policyObject:registrationObject}});
    if (updated.count) await t.$executeRaw`SELECT append_security_audit(${op.wallet},${state},${op.id})`;
  });
  return state;
}

// The installed schema indexes senders and checkpoint ranges, not pure arguments.
// Each pass reads one bounded page. Pin the upper boundary while following cursors.
export async function discoverOperation(db:PrismaClient,op:ManagementOperation,genesis:string,provider=client) {
  if (op.state!=='POSSIBLY_SUBMITTED' || op.scanCheckpoint===null) return;
  const where={id:op.id,state:op.state,scanCheckpoint:op.scanCheckpoint,scanEnd:op.scanEnd,scanCursor:op.scanCursor};
  if (Date.now()-op.createdAt.getTime()>86400000) {
    await db.managementOperation.updateMany({where,data:{state:'UNRESOLVED'}});
    return;
  }
  let end=op.scanEnd;
  if(end===null) {
    const head=await provider.query<{genesis:{digest:string};checkpoint:{sequenceNumber:number}}>({
      query:'{genesis:checkpoint(sequenceNumber:0){digest} checkpoint{sequenceNumber}}',signal:AbortSignal.timeout(5000)});
    if(head.errors?.length || head.data?.genesis.digest!==genesis || !Number.isSafeInteger(head.data.checkpoint.sequenceNumber))
      throw new Error('Discovery head unavailable');
    end=BigInt(head.data.checkpoint.sequenceNumber);
    if(end<=op.scanCheckpoint)return;
    if(end>op.scanCheckpoint+256n)end=op.scanCheckpoint+256n;
  }
  type Page={genesis:{digest:string};transactions:{nodes:{digest:string;transactionBcs:string}[];
    pageInfo:{endCursor:string|null;hasNextPage:boolean}}};
  const reply=await provider.query<Page>({query:`query($filter:TransactionFilter!,$cursor:String){
    genesis:checkpoint(sequenceNumber:0){digest} transactions(first:25,after:$cursor,filter:$filter){
    nodes{digest transactionBcs} pageInfo{endCursor hasNextPage}}}`,variables:{cursor:op.scanCursor,
    filter:{sentAddress:op.wallet,afterCheckpoint:Number(op.scanCheckpoint),beforeCheckpoint:Number(end)+1}},
    signal:AbortSignal.timeout(5000)});
  if(reply.errors?.length || reply.data?.genesis.digest!==genesis)throw new Error('Discovery page unavailable');
  const page=reply.data.transactions;
  if(!Array.isArray(page.nodes)||page.nodes.length>25||typeof page.pageInfo.hasNextPage!=='boolean')
    throw new Error('Incomplete discovery page');
  for(const node of page.nodes) {
    if(matchesTransaction(op.transaction,node.transactionBcs,node.digest)) {
      await db.managementOperation.updateMany({where,data:{digest:node.digest,state:'PENDING'}});
      return;
    }
  }
  if(page.pageInfo.hasNextPage && (!page.pageInfo.endCursor || page.pageInfo.endCursor===op.scanCursor))
    throw new Error('Invalid discovery cursor');
  const data=page.pageInfo.hasNextPage ? {scanEnd:end,scanCursor:page.pageInfo.endCursor} :
    {scanEnd:null,scanCheckpoint:end,scanCursor:null};
  await db.managementOperation.updateMany({where,data});
}
