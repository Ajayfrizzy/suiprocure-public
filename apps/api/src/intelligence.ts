import {hostedInference,HOSTED_PROVIDER} from './hostedAdviser.js';
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import type {PrismaClient} from '@prisma/client';
import type {FastifyInstance} from 'fastify';
import {evaluateQualification,type ProcurementEvidenceReader} from './qualification.js';
import {selectedCommercial} from './agreement.js';

export type Finding={category:string;priority:'Review'|'Monitor'|'Information';kind:'Recorded fact'|'Missing information'|'Potential risk';
  detail:string;source:string;action:string};
type Context={index:number;category:string;priority:string;kind:string};
type Infer=(rows:Context[])=>Promise<string>;
export function localInference(rows:Context[]):Promise<string>{
  if(process.env.SUIPROCURE_ADVISER_MODE==='hosted')return hostedInference(rows);
  if(process.env.SUIPROCURE_ADVISER_MODE && process.env.SUIPROCURE_ADVISER_MODE!=='local')return Promise.reject(Error('Unknown adviser mode'));
  const executable=process.env.SUIPROCURE_LOCAL_ADVISER;
  if(!executable?.startsWith('/'))return Promise.reject(Error('Local model unavailable'));
  return new Promise((resolve,reject)=>{
    const child=execFile(executable,[],{timeout:20000,killSignal:'SIGKILL',maxBuffer:4096,env:{LANG:'en_US.UTF-8'}},
      (err,stdout)=>err?reject(err):resolve(stdout));
    child.stdin?.on('error',reject);
    child.stdin?.end(JSON.stringify(rows));
  });
}
export async function interpret(findings:Finding[],infer:Infer=localInference){
  const context=findings.slice(0,24).map(({category,priority,kind},index)=>({index,category,priority,kind}));
  if(!context.length)return {status:'NO_INPUT'} as const;
  try{
    const raw=await infer(context);
    if(raw.length>4096)throw Error();
    const out=JSON.parse(raw);
    if(!out||!['index,interpretation','index,interpretation,provider'].includes(Object.keys(out).sort().join(','))||!Number.isInteger(out.index)||!context[out.index]||
      typeof out.interpretation!=='string'||!out.interpretation.trim()||out.interpretation.length>240||
      /[<>\u0000-\u001f]|https?:|\d/.test(out.interpretation))throw Error();
    if(out.provider!==undefined&&out.provider!=='Apple Foundation Models'&&out.provider!==HOSTED_PROVIDER&&
       !/^Apple word embedding r[0-9]+ · retrieved guidance$/.test(out.provider))throw Error();
    return {status:'MODEL_INTERPRETATION',provider:out.provider??'Configured local model',text:out.interpretation,source:findings[out.index]!.source,
      inputDigest:createHash('sha256').update(JSON.stringify(context)).digest('hex')} as const;
  }catch{return {status:'MODEL_UNAVAILABLE'} as const;}
}

export function intelligenceRoutes(app:FastifyInstance,db:PrismaClient,read?:ProcurementEvidenceReader){
 app.post<{Params:{organization:string};Body:{award:string;interpret?:boolean}}>('/procurement/:organization/buyer/intelligence',{
  config:{procurementRole:'BUYER_APPROVER'},schema:{body:{type:'object',additionalProperties:false,required:['award'],
  properties:{award:{type:'string',format:'uuid'},interpret:{type:'boolean'}}}}},async(req,reply)=>{
   const selection=await db.commercialSelection.findUnique({where:{awardId:req.body.award}});
   if(!selection||!await db.procurementRfq.count({where:{id:selection.rfqId,buyer:req.params.organization}}))return reply.code(404).send();
   const {terms,rfq}=await selectedCommercial(db,selection.rfqId,selection.manifestDigest);
   const award=selection.awardId,org=req.params.organization;
   const findings:Finding[]=[];
   const add=(category:string,priority:Finding['priority'],kind:Finding['kind'],detail:string,source:string,action:string)=>
     findings.push({category,priority,kind,detail,source,action});
   const quotes=await db.procurementQuote.findMany({where:{rfqId:rfq.id},orderBy:[{supplier:'asc'},{version:'desc'}],distinct:['supplier']});
   const suppliers=[];
   for(const q of quotes){
     const status=await evaluateQualification({buyer:org,supplier:q.supplier,rfqId:rfq.id},q.totalMist.toFixed(),read);
     suppliers.push({supplier:q.supplier,revision:q.version,digest:q.digest,total:q.totalMist.toFixed(),expires:q.expiresAt,
       qualification:status.status,credential:status.status==='ELIGIBLE'?status.evidenceId:null});
     if(status.status!=='ELIGIBLE'||q.expiresAt.getTime()<=Date.now())add('Supplier eligibility','Review','Potential risk',
       q.expiresAt.getTime()<=Date.now()?'Quotation validity has elapsed.':'Current qualification assessment: '+status.status,
       q.digest,'Review the latest quotation and qualification record before selection.');
   }
   const agreement=await db.managementOperation.findFirst({where:{rfqId:rfq.id,manifestDigest:selection.manifestDigest,action:'agreement_ratify',state:'CONFIRMED_AND_PROJECTED'}});
   const events=agreement?await db.deliveryOperation.findMany({where:{agreement:agreement.authorityId,awardId:award,observedAt:{not:null}}}):[];
   const deadline=Number(terms.deliveryEndMs);
   const obligations=(terms.lines as {lineId:string;quantity:string;unitCode:string}[]).map((line,i)=>{
     const accepted=events.filter(e=>e.stage==='accept').reduce((sum,e)=>sum+BigInt(e.quantities[i]!),0n);
     const outstanding=BigInt(line.quantity)-accepted;
     if(agreement&&outstanding>0n&&Date.now()>=deadline)add('Delivery deadline','Review','Potential risk',
       'Delivery window elapsed with outstanding acceptance on '+line.lineId,selection.manifestDigest,'Reconcile delivery and inspection records.');
     return {...line,accepted:String(accepted),outstanding:String(outstanding),deadline:String(terms.deliveryEndMs)};
   });
   for(const receipt of events.filter(e=>e.stage==='receive' && e.observedAt!>BigInt(terms.deliveryEndMs))){
     add('Late receipt','Review','Recorded fact','Receipt for lot '+receipt.lot+' was recorded after the agreed delivery window.',receipt.id,'Review the receipt timestamp and corroborating delivery evidence.');
   }
   for(const e of events.filter(e=>e.stage==='inspect'||e.stage==='challenge')){
     if([...e.contested,...e.rejected].some(v=>BigInt(v)>0n))add('Inspection discrepancy','Review','Recorded fact',
       'Lot '+e.lot+' has a recorded '+e.stage+' event with contested or rejected quantities.',e.id,'Review each affected line and its supporting evidence.');
   }
   // Metadata is limited to the caller’s organization. Decryption is never needed here.
   const versions=await db.evidenceVersion.findMany({where:{awardId:award,organization:org},orderBy:{version:'desc'},distinct:['documentId']});
   if(!versions.length)add('Evidence completeness','Review','Missing information','No document version visible in this organization for the award.',
     selection.manifestDigest,'Check the evidence library for required documents.');
   for(const version of versions){
     const uploadId=version.version===1?version.documentId:(await db.evidenceUpload.findUnique({
       where:{rootId_revision:{rootId:version.documentId,revision:version.version}},select:{id:true}}))?.id;
     const storage=uploadId?await db.evidenceStorage.findUnique({where:{uploadId}}):null;
     add('Storage verification',storage?.health==='CERTIFIED'?'Information':'Review',storage?.checkedAt?'Recorded fact':'Missing information',
       'Version '+version.version+' · last storage observation '+(storage?.checkedAt?storage.health+' at '+storage.checkedAt.toISOString():'unavailable'),
       version.manifestDigest,'Inspect the version and latest storage verification.');
   }
   const cases=agreement?await db.disputeOperation.findMany({where:{award,agreement:agreement.authorityId,checkpoint:{not:null}},orderBy:{checkpoint:'desc'}}):[];
   for(const c of cases)add('Dispute history','Monitor','Recorded fact','Recorded '+c.stage.replaceAll('_',' ')+' at checkpoint '+c.checkpoint,c.id,
     'Review the case timeline and authorized disclosures.');
   const order={Review:0,Monitor:1,Information:2};
   findings.sort((a,b)=>order[a.priority]-order[b.priority]||a.source.localeCompare(b.source));
   const model=req.body.interpret?await interpret(findings):{status:'NOT_REQUESTED'} as const;
   if(model.status==='MODEL_INTERPRETATION'){
     await db.serviceAuditEvent.create({data:{kind:'intelligence.interpreted',details:{organization:org,award,
       actor:req.procurementWallet!,provider:model.provider,source:model.source,inputDigest:model.inputDigest,policyVersion:1}}});
   }
   return {award,manifest:selection.manifestDigest,ratified:!!agreement,suppliers,obligations,findings,
     model};
 });
}
