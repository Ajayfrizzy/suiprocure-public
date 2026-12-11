import {evidenceSealConfig} from './sealConfig.js';
import {createHash,randomUUID} from 'node:crypto';
import {Transaction} from '@mysten/sui/transactions';
import {SuiGraphQLClient} from '@mysten/sui/graphql';
import type {FastifyInstance} from 'fastify';
import type {PrismaClient,DisputeOperation} from '@prisma/client';
import type {AuthorityReader} from './organization.js';
import {arbitratorState,eligiblePerson} from './arbitrator.js';
import {caseLayout} from './dispute.js';

export const panelProvider=new SuiGraphQLClient({network:'testnet',url:'https://graphql.testnet.sui.io/graphql'});
type Subject={buyer:string;supplier:string;trust:string;primary:string[];alternate:string[];manifest:string;
 buyerRecipient:string;supplierRecipient:string;principal:string};
export async function panelCase(db:PrismaClient,row:DisputeOperation,wallet:string,read?:AuthorityReader,provider=panelProvider){
 const i=row.intent as Subject,selection=await db.commercialSelection.findUniqueOrThrow({where:{awardId:row.award}});
 const rfq=await db.procurementRfq.findUniqueOrThrow({where:{id:selection.rfqId}});
 if(!row.caseId||![...i.primary,...i.alternate].includes(wallet))throw Error('No appointment');
 const [buyer,supplier,state]=await Promise.all([read?.(rfq.buyer),read?.(selection.supplier),arbitratorState(wallet,undefined,provider)]);
 if(!buyer||!supplier||buyer.authorityId!==i.buyer||supplier.authorityId!==i.supplier||
   buyer.organization!==rfq.buyer||supplier.organization!==selection.supplier||
   [buyer,supplier].some(s=>s.network!=='sui:testnet'||s.packageId!==process.env.SUI_TESTNET_PACKAGE_ID||s.status!=='finalized'||s.checkpoint!==s.observedHead))throw Error('Parties unavailable');
 const response=await provider.query<{object:{address:string;owner:{__typename:string};asMoveObject:{contents:{type:{repr:string};bcs:string}}}}>({
   query:'query($id:SuiAddress!,$cp:UInt53!){object(address:$id,atCheckpoint:$cp){address owner{__typename} asMoveObject{contents{type{repr} bcs}}}}',
   variables:{id:row.caseId,cp:state.checkpoint},signal:AbortSignal.timeout(5000)});
 const obj=response.data?.object,pkg=process.env.SUI_TESTNET_DISPUTE_PACKAGE_ID;
 if(!pkg||response.errors?.length||obj?.address!==row.caseId||obj.owner.__typename!=='Shared'||obj.asMoveObject.contents.type.repr!==pkg+'::dispute::Case')throw Error('Case unavailable');
 const c=caseLayout.fromBase64(obj.asMoveObject.contents.bcs);
 if(c.id!==row.caseId||c.settled||c.trust!==i.trust||c.agreement!==row.agreement||c.escrow!==row.escrow||
   c.buyer!==buyer.authorityId||c.supplier!==supplier.authorityId||Buffer.from(c.award).toString('hex')!==row.award.replaceAll('-','')||
   Buffer.from(c.lot).toString('hex')!==row.lot.replaceAll('-','')||c.round>1||!c.ballot.panel.includes(wallet)||
   JSON.stringify(c.ballot.panel)!==JSON.stringify(c.round===0?i.primary:i.alternate))throw Error('Inactive appointment');
 await eligiblePerson(state,wallet,i.trust,Uint8Array.from(c.award),buyer,supplier,provider);
 return {c,checkpoint:state.checkpoint,pkg};
}
export function canVote(c:ReturnType<typeof caseLayout.fromBase64>,wallet:string){
 const now=BigInt(Date.now());
 return !c.settled&&!c.ballot.provisional.length&&!c.ballot.voters.includes(wallet)&&now>=BigInt(c.ballot.opens)&&now<BigInt(c.ballot.deadline);
}
export function panelCaseRoutes(app:FastifyInstance,db:PrismaClient,tokenHash:(cookie?:string)=>string|undefined,read?:AuthorityReader){
 app.post<{Body:{caseId?:string;documents?:boolean;supplierMist?:string;reason?:string}}>('/panel/cases',{schema:{body:{type:'object',additionalProperties:false,properties:{
   documents:{type:'boolean'},caseId:{type:'string',pattern:'^0x[0-9a-f]{64}$'},supplierMist:{type:'string',pattern:'^(0|[1-9][0-9]{0,19})$'},reason:{type:'string',minLength:1,maxLength:4000}}}}},async(req,reply)=>{
 const token=tokenHash(req.headers.cookie);
 const session=token&&await db.walletSession.findFirst({where:{tokenHash:token,expiresAt:{gt:new Date()}}});
 if(!session)return reply.code(401).send();
 const wallet=session.wallet;
 const where={stage:'open',checkpoint:{not:null},...(req.body.caseId?{caseId:req.body.caseId}:{}),
   OR:['primary','alternate'].map(key=>({intent:{path:[key],array_contains:[wallet]}}))};
 const rows=await db.disputeOperation.findMany({where});
 const cases=[];
 for(const row of rows){
   let verified;
   try{verified=await panelCase(db,row,wallet,read);}catch{if(req.body.caseId)return reply.code(403).send();continue;}
   const {c,pkg,checkpoint}=verified;
   if(req.body.documents&&req.body.caseId){
     const seal=evidenceSealConfig();
     if(!seal)return reply.code(503).send();
     const documents=await panelDocuments(db,c.id,c.agreement,checkpoint,pkg);
     return {caseId:c.id,agreement:c.agreement,buyer:c.buyer,supplier:c.supplier,trust:c.trust,wallet,documents,
       packageId:pkg,...seal};
   }
   if(!req.body.caseId){cases.push({id:c.id,lot:row.lot,round:c.round,held:c.held,deadline:c.ballot.deadline,
     votes:c.ballot.voters.length,canVote:canVote(c,wallet)});continue;}
   if(!canVote(c,wallet)||!req.body.reason?.trim()||!req.body.supplierMist||BigInt(req.body.supplierMist)>BigInt(c.held))return reply.code(409).send();
   const reason=createHash('sha256').update(req.body.reason.normalize('NFC').trim()).digest('hex');
   const supplierMist=req.body.supplierMist,buyerMist=String(BigInt(c.held)-BigInt(supplierMist));
   const t=new Transaction();t.setSender(wallet);
   t.moveCall({target:pkg+'::dispute::cast',arguments:[t.object(c.id),t.object(c.trust),t.object(c.buyer),t.object(c.supplier),
     t.pure.u64(supplierMist),t.pure.u64(buyerMist),t.pure.vector('u8',Buffer.from(reason,'hex')),t.object.clock()]});
   const transaction=await t.toJSON();
   return db.$transaction(async tx=>{
     await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${row.lot},0))`;
     const votes=await tx.disputeOperation.findMany({where:{caseId:c.id,stage:'cast'}});
     const previous=await tx.managementOperation.findFirst({where:{id:{in:votes.map(v=>v.id)},wallet,
       state:{notIn:['EXPIRED_UNSIGNED','REJECTED','FAILED','CONFIRMED_AND_PROJECTED']}}});
     if(previous)return previous.transaction===transaction?{operationId:previous.id,state:previous.state,wallet}:reply.code(409).send();
     const id=randomUUID();
     await tx.managementOperation.create({data:{id,organization:session.requestedOrganization,wallet,authorityId:c.trust,generation:String(c.round),
       transaction,action:'dispute_cast',state:'UNSIGNED',scanCheckpoint:BigInt(checkpoint)}});
     await tx.disputeOperation.create({data:{id,award:row.award,lot:row.lot,agreement:c.agreement,escrow:c.escrow,caseId:c.id,stage:'cast',
       intent:{...row.intent as Subject,reason,buyerMist,supplierMist,held:c.held}}});
     await tx.$executeRaw`SELECT append_security_audit(${wallet},'dispute.vote_prepared',${id})`;
     return {operationId:id,state:'UNSIGNED',wallet};
   });
 }
 return req.body.caseId?reply.code(403).send():{cases};
 });
}

import {bcs} from '@mysten/sui/bcs';
const disclosed=bcs.struct('DisclosedVersion',{document:bcs.Address,version:bcs.u64()});
const disclosure=bcs.struct('Disclosure',{owner:bcs.Address,manifest:bcs.vector(bcs.u8()),expires:bcs.u64()});
export async function panelDocuments(db:PrismaClient,caseId:string,agreement:string,cp:number,pkg:string){
 const records=await db.disputeOperation.findMany({where:{caseId,stage:'disclose',checkpoint:{not:null}}});
 const documents:{id:string;category:string;version:number;document:string;manifestDigest:string;manifest:unknown}[]=[];
 for(const row of records){
   const intent=row.intent as {document:string;version:number;versionId:string;manifest:string};
   const version=await db.evidenceVersion.findFirst({where:{id:intent.versionId,agreement,manifestDigest:intent.manifest}});
   if(!version)continue;
   const upload=await db.evidenceUpload.findUniqueOrThrow({where:{id:version.documentId}});
   const owner=await db.managementOperation.findUniqueOrThrow({where:{id:row.id}});
   if(upload.policyObject!==intent.document||version.version!==intent.version)continue;
   const name={type:pkg+'::dispute::DisclosedVersion',bcs:disclosed.serialize({document:intent.document,version:intent.version}).toBase64()};
   type Field={type:{repr:string};bcs:string};
   const r=await panelProvider.query<{object:{address:string;dynamicField:{name:Field;value:Field}|null}}>({
     query:'query($id:SuiAddress!,$cp:UInt53!,$name:DynamicFieldName!){object(address:$id,atCheckpoint:$cp){address dynamicField(name:$name){name{type{repr} bcs} value{... on MoveValue{type{repr} bcs}}}}}',
     variables:{id:caseId,cp,name},signal:AbortSignal.timeout(5000)});
   const field=r.data?.object?.dynamicField;
   if(r.errors?.length||r.data?.object?.address!==caseId||!field||field.name.type.repr!==name.type||field.name.bcs!==name.bcs||
      field.value.type.repr!==pkg+'::dispute::Disclosure')continue;
   const value=disclosure.fromBase64(field.value.bcs);
   if(value.owner!==owner.authorityId||BigInt(value.expires)<=BigInt(Date.now())||
     'sha256:'+Buffer.from(value.manifest).toString('hex')!==version.manifestDigest)continue;
   const head=await db.evidenceVersion.findFirst({where:{documentId:version.documentId},orderBy:{version:'desc'}});
   const manifest=await db.evidenceRetrievalManifest.findUnique({where:{versionId:version.id}});
   if(head?.id===version.id&&manifest&&!documents.some(d=>d.id===version.id))documents.push({id:version.id,category:version.category,
     version:version.version,document:intent.document,manifestDigest:intent.manifest,manifest:JSON.parse(manifest.canonical)});
 }
 return documents;
}
