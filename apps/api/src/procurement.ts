import {Transaction} from '@mysten/sui/transactions';
import {TESTNET_V2_PACKAGE} from '@suiprocure/contracts';
import {custodyRoutes} from './custody.js';
import {intelligenceRoutes} from './intelligence.js';
import {quoteIntelligence} from './quoteIntelligence.js';
import {directory,arbitratorState,eligiblePerson,verifyAwardPanel} from './arbitrator.js';
import {disputeRoutes} from './dispute.js';
import {financeRoutes} from './finance.js';
import {deliveryRoutes} from './delivery.js';
import {evidenceRoutes} from './evidence.js';
import {amendmentRoutes,currentAmendment,type Amendment} from './amendments.js';
import {agreementTransaction,fulfillmentReview,fulfillmentTransaction} from './agreement.js';
import type {qualificationConfig} from './qualificationRegistry.js';
import {evaluateQualification,type ProcurementEvidenceReader} from './qualification.js';
import {canonical,commercialDigest,parseCommercialTerms} from './commercial.js';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import type {FastifyInstance} from 'fastify';
import type {PrismaClient} from '@prisma/client';
import type {AuthorityReader,OrganizationSnapshot} from './organization.js';

const uuid={type:'string',pattern:'^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'};
const integer={type:'string',pattern:'^[1-9][0-9]{0,19}$'};
const utc={type:'string',format:'date-time',pattern:'Z$'};
export function permitted(s:OrganizationSnapshot,wallet:string,role:string,now:number) {
  return s.active && s.status==='finalized' && s.checkpoint===s.observedHead && s.members.some(g=>
    g.wallet===wallet && g.scope===s.authorityId && g.role===role && g.generation===s.generation &&
    g.status==='accepted' && g.expiresAt>now && (BigInt(g.permissions??0)&1n)===1n);
}

export function procurement(app:FastifyInstance,db:PrismaClient,read:AuthorityReader|undefined,
  tokenHash:(cookie?:string)=>string|undefined,packageId:string|undefined,readEvidence?:ProcurementEvidenceReader,trust?:ReturnType<typeof qualificationConfig>) {
  const base='/procurement/:organization';
  app.addHook('preHandler',async(req,reply)=>{
    const hash=tokenHash(req.headers.cookie);
    const session=hash && await db.walletSession.findFirst({where:{tokenHash:hash,expiresAt:{gt:new Date()}}});
    if(!session)return reply.code(401).send();
    const {organization}=req.params as {organization:string};
    const role=req.routeOptions.config.procurementRole;
    if(!role)return reply.code(403).send();
    let snapshot;
    try {snapshot=await read?.(organization);}catch{return reply.code(503).send();}
    if(!snapshot || snapshot.organization!==organization || snapshot.packageId!==packageId || snapshot.network!=='sui:testnet')return reply.code(503).send();
    if(session.expiresAt.getTime()<=Date.now() || !(req.routeOptions.url?.includes('/delivery/')?snapshot.active&&snapshot.status==='finalized'&&snapshot.checkpoint===snapshot.observedHead:permitted(snapshot,session.wallet,role,Date.now())))return reply.code(403).send();
    req.procurementWallet=session.wallet;
    req.procurementAuthority=snapshot;
  });
  for(const [side,role] of [['buyer','BUYER_APPROVER'],['supplier','SUPPLIER_APPROVER'],['auditor','AUDITOR']] as const)
  app.get<{Params:{organization:string;id:string}}>(base+'/'+side+'/proofs/:id',{config:{procurementRole:role},
    schema:{params:{type:'object',properties:{id:{type:'string',format:'uuid'},organization:uuid}}}},async(req,reply)=>{
    const operation=await db.managementOperation.findFirst({where:{id:req.params.id,organization:req.params.organization,
      state:{in:['CONFIRMED_AND_PROJECTED','STEP_CONFIRMED']},checkpoint:{not:null},digest:{not:null}},select:{transaction:true,digest:true,checkpoint:true,wallet:true,action:true,authorityId:true,manifestDigest:true}});
    if(!operation||!packageId)return reply.code(404).send();
    const commands=Transaction.from(operation.transaction).getData().commands;
    const proofPackage=commands.some(c=>c.MoveCall?.package===TESTNET_V2_PACKAGE)?TESTNET_V2_PACKAGE:packageId;
    return reply.header('Cache-Control','private, no-store').header('Content-Disposition','attachment; filename="verification-package.json"')
      .send({version:1,network:'sui:testnet',packageId:proofPackage,transaction:operation.digest,checkpoint:String(operation.checkpoint),signer:operation.wallet,
        ...(operation.action==='agreement_ratify'?{event:'terms::AgreementRatified',agreement:operation.authorityId,termsDigest:operation.manifestDigest}:{})});
  });
  intelligenceRoutes(app,db,readEvidence);
  disputeRoutes(app,db);
  amendmentRoutes(app,db);
  financeRoutes(app,db);
  deliveryRoutes(app,db);
  custodyRoutes(app,db,read);
  evidenceRoutes(app,db,packageId,read);
  app.post<{Params:{organization:string;award:string};Body:{id:string;lineId:string;quantity:string}}>(
    base+'/supplier/awards/:award/shipments/plan',{config:{procurementRole:'SUPPLIER_APPROVER'},schema:{
      params:{type:'object',required:['organization','award'],properties:{organization:uuid,award:uuid}},
      body:{type:'object',required:['id','lineId','quantity'],additionalProperties:false,properties:{id:uuid,
        lineId:{type:'string',minLength:1,maxLength:160},quantity:integer}}}},async(req,reply)=>{
      const {award,organization}=req.params;
      const {id,lineId,quantity}=req.body;
      return db.$transaction(async tx=>{
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${award},0))`;
        const selection=await tx.commercialSelection.findFirst({where:{awardId:award,supplier:organization}});
        if(!selection)return reply.code(404).send();
        const agreement=await tx.managementOperation.findFirst({where:{rfqId:selection.rfqId,manifestDigest:selection.manifestDigest,
          action:'agreement_ratify',state:'CONFIRMED_AND_PROJECTED'}});
        if(!agreement)return reply.code(409).send();
        const bytes=Buffer.from(selection.canonicalBytes).toString('utf8');
        if(commercialDigest(bytes)!==selection.manifestDigest)throw Error('Agreement terms integrity failed');
        const manifest=JSON.parse(bytes);
        const terms=parseCommercialTerms(canonical(manifest.terms),manifest.terms.totalMist);
        const amendment=(await currentAmendment(tx,award))?.terms as Amendment|undefined;
        const version=Number(amendment?.version??1);
        if(amendment)terms.lines.forEach((l:{quantity:string},i:number)=>{l.quantity=amendment.remaining[i]!;});
        const line=terms.lines.find((item:{lineId:string})=>item.lineId===lineId);
        if(!line)return reply.code(400).send();
        if(!terms.partialShipmentsAllowed&&quantity!==line.quantity)return reply.code(409).send();
        const old=await tx.shipmentPlan.findUnique({where:{id}});
        if(old){
          if(old.scheduleVersion!==version||old.awardId!==award||old.lineId!==lineId||old.quantity.toFixed()!==quantity||old.planner!==req.procurementWallet)return reply.code(409).send();
          return {id,state:'PLANNED'};
        }
        const allocations:{lineId:string;quantity:string}[]=terms.partialShipmentsAllowed?[{lineId,quantity}]:terms.lines;
        for(const item of allocations){
          const sum=await tx.shipmentPlan.aggregate({where:{awardId:award,lineId:item.lineId,scheduleVersion:version},_sum:{quantity:true}});
          const limit=terms.lines.find((l:{lineId:string})=>l.lineId===item.lineId).quantity;
          if(BigInt(sum._sum.quantity?.toFixed()??0)+BigInt(item.quantity)>BigInt(limit))return reply.code(409).send();
        }
        await tx.shipmentPlan.createMany({data:allocations.map(item=>({id:item.lineId===lineId?id:randomUUID(),shipmentId:id,scheduleVersion:version,
          lineId:item.lineId,quantity:item.quantity,awardId:award,agreement:agreement.authorityId,manifestDigest:selection.manifestDigest,
          supplier:organization,planner:req.procurementWallet!}))});
        await tx.$executeRaw`SELECT append_security_audit(${req.procurementWallet},'shipment.planned',${id})`;
        return {id,state:'PLANNED'};
      });
    });
  const buyer={procurementRole:'BUYER_APPROVER'}, supplier={procurementRole:'SUPPLIER_APPROVER'};
  type Params={organization:string;rfq:string};
  const params={type:'object',properties:{organization:uuid,rfq:uuid}};
  app.post<{Params:Params;Body:{search:string}}>(base+'/suppliers/search',{config:buyer,schema:{params,body:{type:'object',
    required:['search'],properties:{search:{type:'string',maxLength:160}}}}},async(req,reply)=>{
    if(!trust)return reply.code(503).send();
    const policy=trust.policies.get(req.params.organization);
    if(!policy)return reply.code(403).send();
    const rows=await db.businessCredential.findMany({where:{realm:trust.realm,buyer:req.params.organization,
      profile:{contains:req.body.search,mode:'insensitive'},category:policy.category,revoked:false,expiresAt:{gt:new Date()}},
      orderBy:[{profile:'asc'},{id:'asc'}],take:51});
    const profiles=[];
    for(const row of rows.slice(0,50)){
      const result=await evaluateQualification({buyer:row.buyer,supplier:row.supplier,rfqId:''},'0',readEvidence);
      if(result.status==='ELIGIBLE'&&result.evidenceId===row.id)profiles.push({supplier:row.supplier,profile:row.profile,
        issuer:row.issuer,category:row.category,expiresAt:row.expiresAt,evidenceId:row.id});
    }
    return {profiles,more:rows.length>50};
  });
  type Line={lineId:string;specification:string;quantity:string;unit:string};
  app.post<{Params:Params;Body:{id:string;lines:Line[]}}>(base+'/requests/draft',{config:buyer,schema:{params,body:{
    type:'object',required:['id','lines'],properties:{id:uuid,lines:{type:'array',minItems:1,maxItems:100,items:{
      type:'object',required:['lineId','specification','unit','quantity'],properties:{lineId:{type:'string',minLength:1},
      specification:{type:'string',minLength:1},unit:{type:'string',minLength:1},quantity:integer}}}}}}},
    async(req,reply)=>{
      const {id,lines}=req.body;
      if(new Set(lines.map(l=>l.lineId)).size!==lines.length||lines.some(l=>BigInt(l.quantity)>2n**64n-1n))return reply.code(400).send();
      try{return await db.$transaction(async tx=>{
        const draft=await tx.purchaseRequest.create({data:{id,buyer:req.params.organization,lines}});
        await tx.$executeRaw`SELECT append_security_audit(${req.procurementWallet},'purchase_request.drafted',${id})`;
        return draft;
      });}catch(e){if((e as {code?:string}).code==='P2002')return reply.code(409).send();throw e;}
  });
  app.post<{Params:Params}>(base+'/requests/list',{config:buyer,schema:{params}},async req=>
    db.purchaseRequest.findMany({where:{buyer:req.params.organization},orderBy:{id:'desc'}}));
  for(const [action,from,to] of [['submit','DRAFT','SUBMITTED'],['approve','SUBMITTED','APPROVED']] as const){
    app.post<{Params:Params;Body:{id:string}}>(base+'/requests/'+action,{config:buyer,schema:{params,body:{type:'object',required:['id'],properties:{id:uuid}}}},
      async(req,reply)=>db.$transaction(async tx=>{
        const change=await tx.purchaseRequest.updateMany({where:{id:req.body.id,buyer:req.params.organization,state:from},data:{state:to}});
        if(!change.count)return reply.code(409).send();
        await tx.$executeRaw`SELECT append_security_audit(${req.procurementWallet},${'purchase_request.'+action},${req.body.id})`;
        return {state:to};
      }));
  }
  app.post<{Params:Params;Body:{id:string;requestId?:string;specification:string;quantity:string;unit:string;closesAt:string;suppliers:string[]}}>(
    base+'/rfqs/send',{config:buyer,schema:{params,body:{type:'object',required:['id','specification','quantity','unit','closesAt','suppliers'],
      properties:{id:uuid,requestId:uuid,specification:{type:'string',minLength:1,maxLength:4000},quantity:integer,unit:{type:'string',minLength:1,maxLength:32},
        closesAt:utc,suppliers:{type:'array',items:uuid,minItems:1,maxItems:100,uniqueItems:true}}}}},async(req,reply)=>{
    const {suppliers,requestId,...rfq}=req.body;
    if(suppliers.includes(req.params.organization)||Date.parse(rfq.closesAt)<=Date.now()||BigInt(rfq.quantity)>2n**64n-1n)return reply.code(400).send();
    try {await db.$transaction(async tx=>{
      let lines:Line[]=[{lineId:"L1",specification:rfq.specification,unit:rfq.unit,quantity:rfq.quantity}];
      if(requestId){
        const linked=await tx.purchaseRequest.updateMany({where:{id:requestId,buyer:req.params.organization,state:'APPROVED',rfqId:null},
          data:{rfqId:rfq.id,state:'ISSUED'}});
        if(!linked.count)throw Error('REQUEST_INELIGIBLE');
        const request=await tx.purchaseRequest.findUniqueOrThrow({where:{id:requestId}});
        lines=request.lines as Line[];
        const first=lines[0]!;
        if(first.specification!==rfq.specification || first.unit!==rfq.unit || first.quantity!==rfq.quantity)throw Error('REQUEST_INELIGIBLE');
      }
      await tx.procurementRfq.create({data:{...rfq,lines,buyer:req.params.organization,recipients:{create:suppliers.map(supplier=>({supplier}))}}});
      await tx.$executeRaw`SELECT append_security_audit(${req.procurementWallet},'rfq.sent',${rfq.id})`;
    });}catch(e){if((e as Error).message==='REQUEST_INELIGIBLE'||(e as {code?:string}).code==='P2002')return reply.code(409).send();throw e;}
    return reply.code(201).send({id:rfq.id});
  });
  for(const [action,state] of [['close','CLOSED'],['cancel','CANCELLED']] as const){
    app.post<{Params:Params}>(base+'/rfqs/:rfq/'+action,{config:buyer,schema:{params}},async(req,reply)=>
      db.$transaction(async tx=>{
        const {rfq,organization}=req.params;
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${rfq},0))`;
        const row=await tx.procurementRfq.findFirst({where:{id:rfq,buyer:organization}});
        if(!row)return reply.code(404).send();
        if(row.state==='CANCELLED'||row.state===state||await tx.commercialSelection.findFirst({where:{rfqId:rfq}}))return reply.code(409).send();
        await tx.procurementRfq.update({where:{id:rfq},data:{state}});
        await tx.$executeRaw`SELECT append_security_audit(${req.procurementWallet},${'rfq.'+action},${rfq})`;
        return {state};
      }));
  }
  for(const side of ['buyer','supplier'] as const){
    app.post<{Params:Params}>(base+'/'+side+'/rfqs',{schema:{params},config:side==='buyer'?buyer:supplier},async req=>{
      const org=req.params.organization;
      const rows=await db.procurementRfq.findMany({where:side==='buyer'?{buyer:org}:{recipients:{some:{supplier:org}}},
        orderBy:{id:'desc'},include:{recipients:{where:side==='buyer'?{}:{supplier:org},include:{quotes:{orderBy:{version:'desc'}}}}}});
      return rows.map(r=>{const comparison=r.recipients.flatMap(p=>p.quotes.slice(0,1)).sort((a,b)=>
        a.totalMist.comparedTo(b.totalMist)||a.supplier.localeCompare(b.supplier)).map(q=>({supplier:q.supplier,
          version:q.version,totalMist:q.totalMist.toFixed(),digest:q.digest,expired:q.expiresAt.getTime()<=Date.now()}));
        return {...r,comparison,...(side==='buyer'?{advisory:quoteIntelligence(r.id,comparison)}:{})};
      });
    });
  }
  app.post<{Params:Params;Body:{previousVersion:number;totalMist:string;expiresAt:string}}>(base+'/rfqs/:rfq/quote',
    {config:supplier,schema:{params,body:{type:'object',required:['previousVersion','totalMist','expiresAt'],
      properties:{previousVersion:{type:'integer',minimum:0,maximum:2147483646},totalMist:integer,expiresAt:utc}}}},async(req,reply)=>{
    const {organization:supplier,rfq:rfqId}=req.params;
    const {previousVersion,totalMist,expiresAt}=req.body;
    if(BigInt(totalMist)>2n**64n-1n)return reply.code(400).send();
    return db.$transaction(async tx=>{
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${rfqId},0))`;
      const invitation=await tx.procurementRecipient.findUnique({where:{rfqId_supplier:{rfqId,supplier}},include:{rfq:true,quotes:{orderBy:{version:'desc'},take:1}}});
      if(!invitation)return reply.code(404).send();
      if(await tx.commercialSelection.findFirst({where:{rfqId,supplier}}))return reply.code(409).send();
      if(invitation.rfq.state!=='OPEN'||(invitation.quotes[0]?.version??0)!==previousVersion || invitation.rfq.closesAt.getTime()<=Date.now() || Date.parse(expiresAt)<=Date.now())return reply.code(409).send();
      const payload={expiresAt:new Date(expiresAt).toISOString(),rfqId,supplier,totalMist,version:previousVersion+1};
      const digest=createHash('sha256').update('suiprocure.quote.v1\n'+JSON.stringify(payload)).digest('hex');
      const quote=await tx.procurementQuote.create({data:{...payload,digest}});
      await tx.$executeRaw`SELECT append_security_audit(${req.procurementWallet},'quote.submitted',${digest})`;
      return quote;
    });
  });
  app.post<{Params:Params;Body:{supplier:string}}>(base+'/rfqs/:rfq/evaluate',{
    config:buyer,schema:{params,body:{type:'object',required:['supplier'],properties:{supplier:uuid}}}},
    async(req,reply)=>{
      const scope={buyer:req.params.organization,supplier:req.body.supplier,rfqId:req.params.rfq};
      const quote=await db.procurementQuote.findFirst({where:{rfqId:scope.rfqId,supplier:scope.supplier,
        recipient:{rfq:{buyer:scope.buyer}}},orderBy:{version:'desc'}});
      if(!quote)return reply.code(404).send();
      const evaluation=await evaluateQualification(scope,quote.totalMist.toFixed(),readEvidence);
      return {supplier:quote.supplier,version:quote.version,digest:quote.digest,totalMist:quote.totalMist.toFixed(),
        expired:quote.expiresAt.getTime()<=Date.now(),qualification:evaluation.status};
    });
  for(const side of ['buyer','supplier'] as const){
    for(const stage of ['prepare','prepare-fulfillment'] as const){
    app.post<{Params:Params;Body:{digest:string}}>(base+'/'+side+'/rfqs/:rfq/'+stage,{config:side==='buyer'?buyer:supplier,
      schema:{params,body:{type:'object',required:['digest'],properties:{digest:{type:'string',pattern:'^[a-f0-9]{64}$'}}}}},async(req,reply)=>{
      try{return await db.$transaction(async tx=>{
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${req.params.rfq},0))`;
        const op=stage==='prepare-fulfillment'?await fulfillmentTransaction(tx,req.params.rfq,req.body.digest,side,req.params.organization,req.procurementWallet!,read):await agreementTransaction(tx,req.params.rfq,req.body.digest,side,req.params.organization,req.procurementWallet!,read,readEvidence);
        const existing=await tx.managementOperation.findFirst({where:{rfqId:op.rfqId,manifestDigest:op.manifestDigest,
          action:op.action,state:{notIn:['FAILED','EXPIRED_UNSIGNED']}}});
        if(existing)return {operationId:existing.id,state:existing.state,wallet:existing.wallet};
        await tx.managementOperation.create({data:op});
        return {operationId:op.id,state:op.state,wallet:op.wallet};
      });}catch{return reply.code(409).send({state:'RATIFICATION_UNAVAILABLE'});}
    });
    }
    app.post<{Params:Params;Body:{awardId?:string}}>(base+'/'+side+'/rfqs/:rfq/agreement-review',{config:side==='buyer'?buyer:supplier,schema:{params}},async(req,reply)=>{
      const rfqId=req.params.rfq;
      const rfq=await db.procurementRfq.findFirst({where:{id:rfqId,...(side==='buyer'?{buyer:req.params.organization}:{recipients:{some:{supplier:req.params.organization}}})}});
      const awards=rfq&&await db.commercialSelection.findMany({where:{rfqId,...(side==='supplier'?{supplier:req.params.organization}:{})},
        orderBy:{createdAt:'asc'},select:{awardId:true,supplier:true}});
      const requested=req.body?.awardId??awards?.[0]?.awardId;
      const selection=awards?.some(a=>a.awardId===requested)&&requested?await db.commercialSelection.findUnique({where:{awardId:requested}}):null;
      if(!rfq||!selection||(side==='supplier'&&selection.supplier!==req.params.organization))return reply.code(404).send();
      const bytes=Buffer.from(selection.canonicalBytes).toString('utf8');
      if(commercialDigest(bytes)!==selection.manifestDigest)throw Error('Selection integrity check failed');
      const manifest=JSON.parse(bytes);
      const terms=parseCommercialTerms(canonical(manifest.terms),manifest.terms.totalMist);
      const evaluation=await evaluateQualification({buyer:rfq.buyer,supplier:selection.supplier,rfqId},terms.totalMist,readEvidence);
      const timeline=await db.managementOperation.findMany({where:{rfqId,manifestDigest:selection.manifestDigest},
        orderBy:{createdAt:'asc'},select:{id:true,organization:true,action:true,state:true,digest:true,authorityId:true,createdAt:true}});
      const credential=trust&&await db.businessCredential.findFirst({where:{realm:trust.realm,id:manifest.qualificationEvidenceId,
        supplier:selection.supplier,buyer:rfq.buyer},select:{evidenceDigest:true,issuer:true,category:true}});
      const active=await currentAmendment(db,selection.awardId);
      const prospective=active?.terms as Amendment|undefined;
      const shipmentPlans=await db.shipmentPlan.findMany({where:{awardId:selection.awardId,manifestDigest:selection.manifestDigest,scheduleVersion:active?.version??1},
        select:{id:true,lineId:true,quantity:true,createdAt:true},orderBy:{createdAt:'asc'}});
      const finalized=await db.managementOperation.findFirst({where:{rfqId,manifestDigest:selection.manifestDigest,action:'agreement_ratify',state:'CONFIRMED_AND_PROJECTED'}});
      const fulfillmentDigest=finalized?await fulfillmentReview(db,finalized):null;
      return {prospective,fulfillmentDigest,shipmentPlans:shipmentPlans.map(p=>({...p,quantity:p.quantity.toFixed()})),credential,awards,awardId:selection.awardId,timeline,manifestDigest:selection.manifestDigest,selectedAt:selection.createdAt,quote:manifest.selectedQuote,
        qualification:evaluation.status,sourceArtifact:'UNVERIFIED',terms,ratificationStarted:selection.ratificationStarted};
    });
  }
  app.post<{Params:Params;Body:{award:string;wallets?:string[];exchangeMs?:string}}>(base+'/rfqs/:rfq/panel',{config:buyer,schema:{params,
    body:{type:'object',required:['award'],additionalProperties:false,properties:{award:uuid,wallets:{type:'array',minItems:6,maxItems:6,uniqueItems:true,
      items:{type:'string',pattern:'^0x[0-9a-f]{64}$'}},exchangeMs:integer}}}},async(req,reply)=>{
    const rfq=await db.procurementRfq.findFirst({where:{id:req.params.rfq,buyer:req.params.organization}});
    const selection=await db.commercialSelection.findFirst({where:{rfqId:req.params.rfq,awardId:req.body.award}});
    if(!rfq||!selection)return reply.code(404).send();
    if(selection.ratificationStarted)return reply.code(409).send();
    const parties=await Promise.all([read?.(rfq.buyer),read?.(selection.supplier)]);
    const [b,s]=parties,trustId=process.env.SUI_TESTNET_ARBITRATOR_TRUST_ID;
    if(!b||!s||!trustId||b.organization!==rfq.buyer||s.organization!==selection.supplier||
      parties.some(p=>!p?.active||p.status!=='finalized'||p.checkpoint!==p.observedHead||p.network!=='sui:testnet'||p.packageId!==packageId))return reply.code(503).send();
    const award=Buffer.from(selection.awardId.replaceAll('-',''),'hex');
    if(!req.body.wallets){
      const eligible=[];
      for(const c of directory()){
        try{
          const state=await arbitratorState(c.wallet);
          const person=await eligiblePerson(state,c.wallet,trustId,award,b,s);
          if(person===c.person)eligible.push({wallet:c.wallet,label:c.label});
        }catch{continue;}
      }
      return {eligible};
    }
    try{await verifyAwardPanel(trustId,req.body.wallets,award,b,s);}catch{return reply.code(409).send();}
    const manifest=JSON.parse(Buffer.from(selection.canonicalBytes).toString('utf8'));
    const policy={trust:trustId,primary:req.body.wallets.slice(0,3),alternate:req.body.wallets.slice(3),quorum:2,exchangeMs:req.body.exchangeMs,
      decisionWindowMs:'604800000',appealWindowMs:'259200000',alternateWindowMs:'1209600000',bilateralWindowMs:'1209600000',fallback:'DISPUTED_BUYER_REFUND'};
    if(!req.body.exchangeMs)return reply.code(400).send();
    const terms=canonical({...manifest.terms,resolutionPolicy:policy,resolutionPolicyDigest:'sha256:'+createHash('sha256').update(canonical(policy)).digest('hex')});
    parseCommercialTerms(terms,manifest.terms.totalMist);
    return {supplier:selection.supplier,version:selection.version,digest:selection.quoteDigest,terms,previousManifestDigest:selection.manifestDigest};
  });
  for(const action of ['select','reselect'] as const){
  app.post<{Params:Params;Body:{supplier:string;version:number;digest:string;terms:string;previousManifestDigest?:string}}>(base+'/rfqs/:rfq/'+action,{
    config:buyer,schema:{params,body:{type:'object',required:['supplier','version','digest','terms',...(action==='reselect'?['previousManifestDigest']:[])],properties:{previousManifestDigest:{type:'string',pattern:'^[0-9a-f]{64}$'},
      supplier:uuid,version:{type:'integer',minimum:1},digest:{type:'string',pattern:'^[0-9a-f]{64}$'},terms:{type:'string',maxLength:100000}}}}},
    async(req,reply)=>db.$transaction(async tx=>{
      const rfqId=req.params.rfq;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${rfqId},0))`;
      const rfq=await tx.procurementRfq.findFirst({where:{id:rfqId,buyer:req.params.organization}});
      if(!rfq)return reply.code(404).send();
      const request=await tx.purchaseRequest.findFirst({where:{rfqId,buyer:rfq.buyer,state:'ISSUED'}});
      const quote=await tx.procurementQuote.findFirst({where:{rfqId,supplier:req.body.supplier},orderBy:{version:'desc'}});
      const awards=await tx.commercialSelection.findMany({where:{rfqId}});
      const current=action==='reselect'?awards.find(a=>a.manifestDigest===req.body.previousManifestDigest):undefined;
      if(action==='reselect'&&(!current||current.ratificationStarted))return reply.code(409).send();
      if(awards.some(a=>a!==current&&a.supplier===req.body.supplier&&a.version===req.body.version))return reply.code(409).send();
      if(rfq.state==='CANCELLED' || !quote || quote.version!==req.body.version || quote.digest!==req.body.digest ||
        quote.expiresAt.getTime()<=Date.now())return reply.code(409).send();
      let terms;
      try{terms=parseCommercialTerms(req.body.terms,quote.totalMist.toFixed());}catch{return reply.code(400).send();}
      const lines=rfq.lines as Line[];
      const remaining=new Map(lines.map(line=>[line.lineId,BigInt(line.quantity)]));
      for(const other of awards){
        if(other===current)continue;
        const bytes=Buffer.from(other.canonicalBytes).toString('utf8');
        if(commercialDigest(bytes)!==other.manifestDigest)throw Error('Award allocation integrity failure');
        for(const line of JSON.parse(bytes).terms.lines){
          remaining.set(line.lineId,(remaining.get(line.lineId)??0n)-BigInt(line.quantity));
        }
      }
      for(const term of terms.lines){
        const line=lines.find(l=>l.lineId===term.lineId);
        if(!line||term.unitCode!==line.unit||term.specificationCommitment!=='sha256:'+createHash('sha256').update(line.specification).digest('hex'))return reply.code(400).send();
        if(BigInt(term.quantity)>remaining.get(line.lineId)!)return reply.code(409).send();
      }
      const eligibility=await evaluateQualification({buyer:rfq.buyer,supplier:quote.supplier,rfqId},quote.totalMist.toFixed(),readEvidence);
      if(eligibility.status!=='ELIGIBLE')return reply.code(eligibility.status==='UNAVAILABLE'?503:409).send({qualification:eligibility.status});
      const credential={buyer:rfq.buyer,supplier:quote.supplier,rfqId,evidenceId:eligibility.evidenceId};
      await tx.supplierQualification.upsert({where:{buyer_supplier_rfqId_evidenceId:credential},
        create:{...credential,issuer:eligibility.issuer,expiresAt:new Date(eligibility.expiresAt)},
        update:{issuer:eligibility.issuer,expiresAt:new Date(eligibility.expiresAt),checkedAt:new Date()}});
      const uuidBytes=randomBytes(16);
      uuidBytes.writeUIntBE(Date.now(),0,6);
      uuidBytes[6]=(uuidBytes[6]!&15)|112;
      uuidBytes[8]=(uuidBytes[8]!&63)|128;
      const awardId=current?.awardId??uuidBytes.toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.+)$/,'$1-$2-$3-$4-$5');
      const manifest={agreementId:awardId,schema:'suiprocure.commercial.v1',network:'sui:testnet',identityPackageId:packageId!,
        salt:randomBytes(32).toString('hex'),buyerOrg:rfq.buyer,supplierOrg:quote.supplier,purchaseRequestId:request?.id??null,
        rfqId,selectedQuote:{id:rfqId+'/'+quote.supplier,version:quote.version,digest:quote.digest},
        qualificationEvidenceId:eligibility.evidenceId,expiresAt:quote.expiresAt.toISOString(),terms};
      const bytes=canonical(manifest);
      const manifestDigest=commercialDigest(bytes);
      if(current){
        await tx.supersededSelection.create({data:{manifestDigest:current.manifestDigest,canonicalBytes:current.canonicalBytes,
          replacementDigest:manifestDigest,rfqId,supersededBy:req.procurementWallet!,selectedAt:current.createdAt}});
        await tx.commercialSelection.delete({where:{manifestDigest:current.manifestDigest}});
      }
      await tx.commercialSelection.create({data:{awardId,rfqId,supplier:quote.supplier,version:quote.version,quoteDigest:quote.digest,
        canonicalBytes:Buffer.from(bytes),manifestDigest}});
      await tx.$executeRaw`SELECT append_security_audit(${req.procurementWallet},${action==='select'?'quote.selected':'quote.reselected'},${manifestDigest})`;
      return {state:'SELECTED',awardId,manifestDigest,canonicalTerms:bytes};
    }));
  }

}
declare module 'fastify' {
  interface FastifyContextConfig { procurementRole?: string }
  interface FastifyRequest { procurementWallet?: string; procurementAuthority?: OrganizationSnapshot }
}
