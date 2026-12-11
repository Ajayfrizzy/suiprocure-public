import {syntheticGovernanceAllowed} from './hostedRealm.js';
import {bcs} from '@mysten/sui/bcs';
import {SuiGraphQLClient} from '@mysten/sui/graphql';
import {Transaction,type TransactionArgument} from '@mysten/sui/transactions';
import {testnetGenesis} from './registration.js';

const client = new SuiGraphQLClient({network:'testnet',url:'https://graphql.testnet.sui.io/graphql'});
const addr = /^0x[0-9a-f]{64}$/;
const bytes = bcs.vector(bcs.u8());
const table = bcs.struct('Table',{id:bcs.Address,size:bcs.u64()});
const trustLayout = bcs.struct('Trust',{id:bcs.Address,registry:bcs.Address,registrar:bcs.Address,
  verifier:bcs.Address,expires:bcs.u64(),people:table,members:table,declarations:table});
export const arbitratorRequest = bcs.struct('Request',{id:bcs.Address,trust:bcs.Address,wallet:bcs.Address,
  person:bytes,expires:bcs.u64(),reviewed:bcs.bool()});
const admission = bcs.struct('Admission',{person:bytes,expires:bcs.u64(),status:bcs.u8()});
type Field = {type:{repr:string};bcs:string};
type ObjectResult = {address:string;owner:{__typename:string};asMoveObject:{contents:Field}};
type MemberField = {name:Field;value:Field};
const objectFields = 'address owner{__typename} asMoveObject{contents{type{repr} bcs}}';

export async function arbitratorState(wallet:string,requestId?:string,provider=client,at?:number){
  const env=process.env, pkg=env.SUI_TESTNET_ARBITRATOR_PACKAGE_ID, id=env.SUI_TESTNET_ARBITRATOR_TRUST_ID;
  if(!syntheticGovernanceAllowed(env)||env.SUIPROCURE_TRUST_DOMAIN!=='synthetic-testnet'||
    env.SUI_TESTNET_GENESIS_DIGEST!==testnetGenesis||!pkg||!addr.test(pkg)||!id||!addr.test(id)||
    !addr.test(wallet)||(requestId&&!addr.test(requestId)))throw Error('Arbitrator trust unavailable');
  const head=await provider.query<{genesis:{digest:string};checkpoint:{sequenceNumber:number;timestamp:string}}>({
    query:'{genesis:checkpoint(sequenceNumber:0){digest} checkpoint{sequenceNumber timestamp}}',signal:AbortSignal.timeout(5000)});
  const cp=head.data?.checkpoint;
  if(head.errors?.length||head.data?.genesis.digest!==testnetGenesis||!cp||!Number.isSafeInteger(cp.sequenceNumber)||
    !(Date.now()-Date.parse(cp.timestamp)>=0&&Date.now()-Date.parse(cp.timestamp)<=15000))throw Error('Current checkpoint unavailable');
  const checkpoint=at??cp.sequenceNumber;
  if(!Number.isSafeInteger(checkpoint)||checkpoint<0||checkpoint>cp.sequenceNumber)throw Error('Invalid checkpoint');
  const result=await provider.query<{trust:ObjectResult;request?:ObjectResult}>({
    query:`query($id:SuiAddress!,$cp:UInt53!${requestId?',$request:SuiAddress!':''}){
      trust:object(address:$id,atCheckpoint:$cp){${objectFields}}
      ${requestId?'request:object(address:$request,atCheckpoint:$cp){'+objectFields+'}':''}}`,
    variables:{id,cp:checkpoint,...(requestId?{request:requestId}:{})},signal:AbortSignal.timeout(5000)});
  const obj=result.data?.trust;
  if(result.errors?.length||obj?.address!==id||obj.owner.__typename!=='Shared'||
    obj.asMoveObject.contents.type.repr!==pkg+'::arbitrator::Trust')throw Error('Trust object mismatch');
  const trust=trustLayout.fromBase64(obj.asMoveObject.contents.bcs);
  if(trust.id!==id||trust.registry!==env.SUI_TESTNET_REGISTRY_ID||trust.registrar===trust.verifier||
    trust.registrar!==env.SUI_TESTNET_ARBITRATOR_REGISTRAR||trust.verifier!==env.SUI_TESTNET_ARBITRATOR_VERIFIER||
    (at===undefined&&BigInt(trust.expires)<=BigInt(Date.now())))throw Error('Inactive arbitrator trust');
  let request;
  if(requestId){
    const r=result.data?.request;
    if(r?.address!==requestId||r.owner.__typename!=='Shared'||r.asMoveObject.contents.type.repr!==pkg+'::arbitrator::Request')throw Error('Unknown request');
    request=arbitratorRequest.fromBase64(r.asMoveObject.contents.bcs);
    if(request.id!==requestId||request.trust!==id||request.person.length!==32)throw Error('Unbound admission request');
  }
  const name={type:'address',bcs:bcs.Address.serialize(wallet).toBase64()};
  const members=await provider.query<{object:{address:string;dynamicField:MemberField|null}}>({
    query:'query($id:SuiAddress!,$cp:UInt53!,$name:DynamicFieldName!){object:address(address:$id,atCheckpoint:$cp){address dynamicField(name:$name){name{type{repr} bcs} value{... on MoveValue{type{repr} bcs}}}}}',
    variables:{id:trust.members.id,cp:checkpoint,name},signal:AbortSignal.timeout(5000)});
  if(members.errors?.length||members.data?.object?.address!==trust.members.id)throw Error('Admission unavailable');
  const field=members.data.object.dynamicField;
  if(field!==null&&(field?.name.type.repr!=='address'||field.name.bcs!==name.bcs||
    field.value.type.repr!==pkg+'::arbitrator::Admission'))throw Error('Admission binding mismatch');
  const member=field?admission.fromBase64(field.value.bcs):null;
  if(member&&(member.person.length!==32||member.status>2))throw Error('Invalid admission');
  return {pkg,trust,request,member,checkpoint};
}

export type GovernanceAction='request'|'attest'|'countersign'|'suspend'|'revoke';
export function governanceTransaction(action:GovernanceAction,wallet:string,target:string,
  state:Awaited<ReturnType<typeof arbitratorState>>,person:string,expires:string){
  const {trust,request,member,pkg}=state;
  if(!/^[0-9a-f]{64}$/.test(person)||!/^\d{1,20}$/.test(expires))throw Error('Invalid synthetic identity');
  const tx=new Transaction();tx.setSender(wallet);
  const args:TransactionArgument[]=[tx.object(trust.id)];
  if(action==='request'){
    if(wallet!==target||[trust.registrar,trust.verifier].includes(wallet)||member||
      BigInt(expires)<=BigInt(Date.now())||BigInt(expires)>BigInt(trust.expires))throw Error('Invalid applicant or expiry');
    args.push(tx.pure.vector('u8',Buffer.from(person,'hex')),tx.pure.u64(expires),tx.object.clock());
  }else if(action==='attest'||action==='countersign'){
    if(wallet!==(action==='attest'?trust.registrar:trust.verifier)||!request||member||request.wallet!==target||
      request.reviewed!==(action==='countersign')||request.expires!==expires||BigInt(expires)<=BigInt(Date.now())||
      Buffer.from(request.person).toString('hex')!==person)throw Error('Admission review unavailable');
    args.push(tx.object(request.id),tx.object.clock());
  }else{
    if(![trust.registrar,trust.verifier].includes(wallet)||!member||member.status===2||
      Buffer.from(member.person).toString('hex')!==person)throw Error('Restriction unavailable');
    args.push(tx.pure.address(target),tx.pure.bool(action==='revoke'));
  }
  tx.moveCall({target:pkg+'::arbitrator::'+(['suspend','revoke'].includes(action)?'restrict':action),arguments:args});
  return tx;
}

import {randomUUID} from 'node:crypto';
import type {FastifyInstance} from 'fastify';
import type {PrismaClient,ManagementOperation} from '@prisma/client';

type Candidate={label:string;wallet:string;person:string;expires:string};
export function directory():Candidate[]{
  const rows:unknown=JSON.parse(process.env.SUI_TESTNET_ARBITRATOR_FIXTURES??'[]');
  if(!Array.isArray(rows)||rows.length>64||rows.some(c=>!c||typeof c.label!=='string'||!c.label.trim()||
    !addr.test(c.wallet)||!/^[a-f0-9]{64}$/.test(c.person)||!/^\d{1,20}$/.test(c.expires))||
    new Set(rows.map(c=>c.wallet)).size!==rows.length||new Set(rows.map(c=>c.person)).size!==rows.length)
    throw Error('Invalid synthetic candidate directory');
  return rows;
}
async function prepareCandidate(db:PrismaClient,action:GovernanceAction,wallet:string,c:Candidate){
  const request=await db.managementOperation.findFirst({where:{action:'arbitrator_request',wallet:c.wallet,
    manifestDigest:c.person,generation:c.expires,state:'STEP_CONFIRMED'},orderBy:{createdAt:'desc'}});
  const review=action==='attest'||action==='countersign';
  if(review&&!request)throw Error('Finalized request required');
  const state=await arbitratorState(c.wallet,review?request!.authorityId:undefined);
  const tx=governanceTransaction(action,wallet,c.wallet,state,c.person,c.expires);
  return {transaction:await tx.toJSON(),checkpoint:state.checkpoint};
}
export async function refreshCandidate(db:PrismaClient,op:ManagementOperation){
  const c=directory().find(c=>c.person===op.manifestDigest&&c.expires===op.generation);
  if(!c)throw Error('Candidate unavailable');
  return prepareCandidate(db,op.action.slice(11) as GovernanceAction,op.wallet,c);
}
export function arbitratorRoutes(app:FastifyInstance,db:PrismaClient,tokenHash:(cookie?:string)=>string|undefined){
  app.post<{Body:{action?:GovernanceAction;candidate?:string}}>('/arbitrators',{
    schema:{body:{type:'object',additionalProperties:false,properties:{candidate:{type:'string',maxLength:66},
      action:{enum:['request','attest','countersign','suspend','revoke']}}}}},async(req,reply)=>{
    const token=tokenHash(req.headers.cookie);
    const session=token&&await db.walletSession.findFirst({where:{tokenHash:token,expiresAt:{gt:new Date()}}});
    if(!session)return reply.code(401).send();
    const {wallet}=session;
    let state,rows;
    try{state=await arbitratorState(wallet);rows=directory();}catch{return reply.code(503).send();}
    const reviewer=wallet===state.trust.registrar||wallet===state.trust.verifier;
    const visible=rows.filter(c=>reviewer||wallet===c.wallet);
    if(!req.body.action)return {wallet,role:wallet===state.trust.registrar?'REGISTRAR':wallet===state.trust.verifier?'VERIFIER':'APPLICANT',
      candidates:await Promise.all(visible.map(async c=>{
        const current=await arbitratorState(c.wallet,undefined,undefined,state.checkpoint);
        const member=current.member;
        let status='AWAITING_ADMISSION';
        if(member){
          if(Buffer.from(member.person).toString('hex')!==c.person||member.expires!==c.expires)status='IDENTITY_MISMATCH';
          else if(member.status===2)status='REVOKED';
          else if(member.status===1)status='SUSPENDED';
          else status=BigInt(member.expires)<=BigInt(Date.now())?'EXPIRED':'ACTIVE';
        }
        return {wallet:c.wallet,label:c.label,expiry:member?.expires??c.expires,status};
      }))};
    const candidate=visible.find(c=>c.wallet===req.body.candidate);
    if(!candidate)return reply.code(403).send();
    const action=req.body.action;
    try{
      const prepared=await prepareCandidate(db,action,wallet,candidate);
      return await db.$transaction(async tx=>{
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${candidate.person},0))`;
        const previous=await tx.managementOperation.findFirst({where:{action:'arbitrator_'+action,
          manifestDigest:candidate.person,state:{notIn:['FAILED','REJECTED','EXPIRED_UNSIGNED']}}});
        if(previous){
          if(previous.wallet!==wallet||previous.transaction!==prepared.transaction)throw Error('Conflicting operation');
          return {operationId:previous.id,state:previous.state,wallet};
        }
        const id=randomUUID();
        await tx.managementOperation.create({data:{id,wallet,organization:session.requestedOrganization,
          action:'arbitrator_'+action,manifestDigest:candidate.person,generation:candidate.expires,authorityId:candidate.wallet,
          scanCheckpoint:BigInt(prepared.checkpoint),transaction:prepared.transaction,state:'UNSIGNED'}});
        await tx.$executeRaw`SELECT append_security_audit(${wallet},'arbitrator.prepared',${id})`;
        return {operationId:id,state:'UNSIGNED',wallet};
      });
    }catch{return reply.code(409).send({error:'Admission action unavailable'});}
  });
}
export async function verifyCandidate(op:ManagementOperation,outputs:(ObjectResult|null|{address:string;asMoveObject?:{contents:Field}})[],cp:number,provider=client){
  const action=op.action.slice(11);
  const state=await arbitratorState(op.authorityId,undefined,provider,cp);
  if(action==='request'||action==='attest'){
    const expected=Transaction.from(op.transaction).getData().inputs[1]?.UnresolvedObject?.objectId;
    const matches=outputs.filter(o=>o?.asMoveObject?.contents.type.repr===state.pkg+'::arbitrator::Request');
    const out=matches[0];
    if(matches.length!==1||!out?.asMoveObject)return;
    const r=arbitratorRequest.fromBase64(out.asMoveObject.contents.bcs);
    if(r.id!==out.address||r.wallet!==op.authorityId||r.trust!==state.trust.id||r.expires!==op.generation||
      Buffer.from(r.person).toString('hex')!==op.manifestDigest||r.reviewed!==(action==='attest')||
      (action==='attest'&&r.id!==expected))return;
    return r.id;
  }
  if(state.member&&Buffer.from(state.member.person).toString('hex')===op.manifestDigest&&
    state.member.expires===op.generation&&state.member.status===({countersign:0,suspend:1,revoke:2} as Record<string,number>)[action])
    return op.authorityId;
}

import type {OrganizationSnapshot} from './organization.js';

const declarationKey=bcs.struct('Declaration',{wallet:bcs.Address,buyer:bcs.Address,supplier:bcs.Address,award:bytes});
export async function verifyAwardPanel(trustId:string,wallets:string[],award:Uint8Array,
  buyer:OrganizationSnapshot,supplier:OrganizationSnapshot,provider=client){
  if(award.length!==16||wallets.length!==6||new Set(wallets).size!==6||
    ![buyer,supplier].every(org=>org.status==='finalized'&&org.active&&org.checkpoint===org.observedHead))
    throw Error('Invalid panel or parties');
  const first=await arbitratorState(wallets[0]!,undefined,provider);
  const identities=await Promise.all(wallets.map(async(wallet,index)=>{
    const state=index===0?first:await arbitratorState(wallet,undefined,provider,first.checkpoint);
    return eligiblePerson(state,wallet,trustId,award,buyer,supplier,provider);
  }));
  if(new Set(identities).size!==6)throw Error('Six independent admitted people required');
}

export async function eligiblePerson(state:Awaited<ReturnType<typeof arbitratorState>>,wallet:string,trustId:string,
  award:Uint8Array,buyer:OrganizationSnapshot,supplier:OrganizationSnapshot,provider=client){
    const {trust,member}=state;
    if(trust.id!==trustId||!member||member.status!==0||BigInt(member.expires)<=BigInt(Date.now())||
      BigInt(trust.expires)<=BigInt(Date.now())||
      [buyer,supplier].some(org=>org.controller===wallet||org.members.some(g=>g.wallet===wallet&&g.status==='accepted'&&
        g.generation===org.generation&&g.expiresAt>Date.now())))throw Error('Panel member ineligible');
    const name={type:state.pkg+'::arbitrator::Declaration',bcs:declarationKey.serialize({
      wallet,buyer:buyer.authorityId,supplier:supplier.authorityId,award}).toBase64()};
    const response=await provider.query<{object:{address:string;dynamicField:MemberField|null}}>({
      query:'query($id:SuiAddress!,$cp:UInt53!,$name:DynamicFieldName!){object:address(address:$id,atCheckpoint:$cp){address dynamicField(name:$name){name{type{repr} bcs} value{... on MoveValue{type{repr} bcs}}}}}',
      variables:{id:trust.declarations.id,cp:state.checkpoint,name},signal:AbortSignal.timeout(5000)});
    const object=response.data?.object, field=object?.dynamicField;
    if(response.errors?.length||object?.address!==trust.declarations.id||field?.name.type.repr!==name.type||
      field.name.bcs!==name.bcs||field.value.type.repr!=='bool'||field.value.bcs!==bcs.bool().serialize(false).toBase64())
      throw Error('Current award-specific conflict clearance required');
    return Buffer.from(member.person).toString('hex');
}
