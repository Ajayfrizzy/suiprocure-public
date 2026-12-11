import {randomUUID} from 'node:crypto';
import {bcs} from '@mysten/sui/bcs';
import {Transaction} from '@mysten/sui/transactions';
import {SuiGraphQLClient} from '@mysten/sui/graphql';
import type {FastifyInstance} from 'fastify';
import type {PrismaClient,ManagementOperation} from '@prisma/client';
import type {AuthorityReader} from './organization.js';
import {arbitratorState} from './arbitrator.js';

export const declarationProvider=new SuiGraphQLClient({network:'testnet',url:'https://graphql.testnet.sui.io/graphql'});
const key=bcs.struct('Declaration',{wallet:bcs.Address,buyer:bcs.Address,supplier:bcs.Address,award:bcs.vector(bcs.u8())});
type Field={type:{repr:string};bcs:string};
async function declaration(wallet:string,buyer:string,supplier:string,award:string,provider=declarationProvider,checkpoint?:number){
  const state=await arbitratorState(wallet,undefined,provider,checkpoint);
  if(!state.member||state.member.status!==0||BigInt(state.member.expires)<=BigInt(Date.now()))throw Error('Inactive admission');
  const name={type:state.pkg+'::arbitrator::Declaration',bcs:key.serialize({wallet,buyer,supplier,award:Buffer.from(award.replaceAll('-',''),'hex')}).toBase64()};
  const response=await provider.query<{object:{address:string;dynamicField:null|{name:Field;value:Field}}}>({
    query:'query($id:SuiAddress!,$cp:UInt53!,$name:DynamicFieldName!){object(address:$id,atCheckpoint:$cp){address dynamicField(name:$name){name{type{repr} bcs} value{... on MoveValue{type{repr} bcs}}}}}',
    variables:{id:state.trust.declarations.id,cp:state.checkpoint,name},signal:AbortSignal.timeout(5000)});
  const obj=response.data?.object;
  if(response.errors?.length||obj?.address!==state.trust.declarations.id)throw Error('Declaration unavailable');
  const field=obj.dynamicField;
  if(field!==null&&(field.name.type.repr!==name.type||field.name.bcs!==name.bcs||field.value.type.repr!=='bool'||
    !['AA==','AQ=='].includes(field.value.bcs)))throw Error('Invalid declaration');
  return {state,value:field===null?null:bcs.bool().fromBase64(field.value.bcs)};
}
async function prepare(db:PrismaClient,wallet:string,award:string,conflict:boolean,read?:AuthorityReader){
  const selection=await db.commercialSelection.findUniqueOrThrow({where:{awardId:award}});
  const rfq=await db.procurementRfq.findUniqueOrThrow({where:{id:selection.rfqId}});
  const [buyer,supplier]=await Promise.all([read?.(rfq.buyer),read?.(selection.supplier)]);
  if(!buyer||!supplier||buyer.organization!==rfq.buyer||supplier.organization!==selection.supplier||
    [buyer,supplier].some(p=>p.status!=='finalized'||p.checkpoint!==p.observedHead||p.packageId!==process.env.SUI_TESTNET_PACKAGE_ID||p.network!=='sui:testnet'))throw Error('Unknown parties');
  const {state,value}=await declaration(wallet,buyer.authorityId,supplier.authorityId,award);
  if(value===true||value===conflict)throw Error('Declaration already recorded');
  const tx=new Transaction();tx.setSender(wallet);
  tx.moveCall({target:state.pkg+'::arbitrator::declare',arguments:[tx.object(state.trust.id),tx.object(buyer.authorityId),tx.object(supplier.authorityId),
    tx.pure.vector('u8',Buffer.from(award.replaceAll('-',''),'hex')),tx.pure.bool(conflict)]});
  return {transaction:await tx.toJSON(),authorityId:state.trust.id,checkpoint:state.checkpoint};
}
export async function declarationRelease(db:PrismaClient,op:ManagementOperation,read?:AuthorityReader){
  try{return (await prepare(db,op.wallet,op.manifestDigest!,op.generation==='conflict',read)).transaction===op.transaction;}catch{return false;}
}
export async function declarationReceipt(op:ManagementOperation,cp:number,provider=declarationProvider){
  const data=Transaction.from(op.transaction).getData(),buyer=data.inputs[1]?.UnresolvedObject?.objectId,supplier=data.inputs[2]?.UnresolvedObject?.objectId;
  if(!buyer||!supplier||!op.manifestDigest)return false;
  const {state,value}=await declaration(op.wallet,buyer,supplier,op.manifestDigest,provider,cp);
  return state.trust.id===op.authorityId&&value===(op.generation==='conflict');
}
export function declarationRoutes(app:FastifyInstance,db:PrismaClient,tokenHash:(s?:string)=>string|undefined,read?:AuthorityReader){
 app.post<{Body:{award:string;conflict:boolean}}>('/panel/declarations',{schema:{body:{type:'object',additionalProperties:false,
   required:['award','conflict'],properties:{award:{type:'string',format:'uuid'},conflict:{type:'boolean'}}}}},async(req,reply)=>{
   const token=tokenHash(req.headers.cookie);
   const session=token&&await db.walletSession.findFirst({where:{tokenHash:token,expiresAt:{gt:new Date()}}});
   if(!session)return reply.code(401).send();
   const {award,conflict}=req.body,wallet=session.wallet;
   try{
     const prepared=await prepare(db,wallet,award,conflict,read);
     return await db.$transaction(async tx=>{
       await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${wallet+award},0))`;
       const pending=await tx.managementOperation.findFirst({where:{wallet,manifestDigest:award,action:'panel_declaration',
         state:{notIn:['STEP_CONFIRMED','EXPIRED_UNSIGNED','FAILED','REJECTED']}}});
       if(pending)return pending.transaction===prepared.transaction?{operationId:pending.id,state:pending.state,wallet}:reply.code(409).send();
       const id=randomUUID();
       await tx.managementOperation.create({data:{id,organization:session.requestedOrganization,wallet,action:'panel_declaration',authorityId:prepared.authorityId,
         manifestDigest:award,generation:conflict?'conflict':'clear',state:'UNSIGNED',transaction:prepared.transaction,scanCheckpoint:BigInt(prepared.checkpoint)}});
       await tx.$executeRaw`SELECT append_security_audit(${wallet},'panel.declaration_prepared',${id})`;
       return {operationId:id,state:'UNSIGNED',wallet};
     });
   }catch{return reply.code(409).send();}
 });
}
