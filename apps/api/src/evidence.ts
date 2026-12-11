import {evidenceSealConfig} from './sealConfig.js';
import type {AuthorityReader} from './organization.js';
import {storageProvider} from './storage.js';
import {Transaction} from '@mysten/sui/transactions';
import {randomUUID} from 'node:crypto';
import type {FastifyInstance} from 'fastify';
import type {EvidenceUpload,Prisma,PrismaClient} from '@prisma/client';
import {sealWriteVersion,canonicalEvidence,associatedData,manifestDigest} from '@suiprocure/contracts';
import {verifyPersonalMessageSignature} from '@mysten/sui/verify';

const uuid={type:'string',pattern:'^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'};
const digest={type:'string',pattern:'^sha256:[0-9a-f]{64}$'};
type Params={organization:string;award:string};
type Draft={id:string;documentId:string;category:string;version:number;previousDigest:string|null;manifestDigest:string;expiresAt:string;signature?:string};
const properties={id:uuid,documentId:uuid,category:{enum:['COMMERCIAL_DOCUMENT','SUPPLIER_QUALIFICATION','QUOTATION']},
  version:{type:'integer',minimum:1,maximum:2147483647},previousDigest:{anyOf:[digest,{type:'null'}]},manifestDigest:digest,
  expiresAt:{type:'string',format:'date-time'},signature:{type:'string',maxLength:8192}};
// Last pre-correction Testnet observation. createdAt is assigned by PostgreSQL.
const legacyCutover = Date.parse('2026-12-08T08:20:17.547Z');

async function uploadPolicy(db:Prisma.TransactionClient,awardId:string,upload?:EvidenceUpload,purpose:'write'|'resume'|'read'='write') {
  const seal=evidenceSealConfig();
  if(!seal)return;
  const selection=await db.commercialSelection.findUniqueOrThrow({where:{awardId}});
  const {terms}=JSON.parse(Buffer.from(selection.canonicalBytes).toString('utf8'));
  const policyDigest=terms.evidencePolicyDigest;
  let historical=false;
  if(purpose!=='read' && upload && upload.createdAt.getTime()<legacyCutover){
    const version=await db.evidenceVersion.findUnique({where:{documentId_version:{documentId:upload.rootId??upload.id,version:upload.revision}}});
    historical=!version && (purpose==='resume' || !await db.evidenceStorage.findUnique({where:{uploadId:upload.id}}));
  }
  const writeVersion=purpose==='read'?undefined:sealWriteVersion(seal.profile,policyDigest,historical);
  return {...seal,policyDigest,writeVersion};
}
export function evidenceRoutes(app:FastifyInstance,db:PrismaClient,packageId:string|undefined,read?:AuthorityReader){
 for(const side of ['buyer','supplier'] as const){
  const prefix='/procurement/:organization/'+side+'/awards/:award/evidence';
  const config={procurementRole:side==='buyer'?'BUYER_APPROVER':'SUPPLIER_APPROVER'};
  const params={type:'object',required:['organization','award'],properties:{organization:uuid,award:uuid}};
  async function binding(p:Params){
    const selection=await db.commercialSelection.findUnique({where:{awardId:p.award}});
    if(!selection)return;
    const rfq=await db.procurementRfq.findUniqueOrThrow({where:{id:selection.rfqId}});
    if((side==='buyer'?rfq.buyer:selection.supplier)!==p.organization)return;
    return db.managementOperation.findFirst({where:{action:'agreement_ratify',rfqId:rfq.id,manifestDigest:selection.manifestDigest,state:'CONFIRMED_AND_PROJECTED'}});
  }
  app.post<{Params:Params;Body:{id:string;category:string}}>(prefix+'/prepare-document',{config,schema:{params,
    body:{type:'object',required:['id','category'],properties:{id:uuid,category:properties.category}}}},async(req,reply)=>{
    const agreement=await binding(req.params);
    if(!agreement)return reply.code(404).send();
    const state=req.procurementAuthority!,wallet=req.procurementWallet!;
    const pkg=process.env.SUI_TESTNET_EVIDENCE_PACKAGE_ID;
    if(!pkg||!/^0x[0-9a-f]{64}$/.test(pkg))return reply.code(503).send({state:'POLICY_UNAVAILABLE'});
    const grant=state.members.find(g=>g.wallet===wallet&&g.role===config.procurementRole&&g.scope===state.authorityId&&
      g.generation===state.generation&&g.status==='accepted'&&g.expiresAt>Date.now()&&(BigInt(g.permissions??0)&1n)===1n);
    if(!grant?.nonce)return reply.code(403).send();
    return db.$transaction(async tx=>{
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${req.body.id},0))`;
      const old=await tx.evidenceUpload.findUnique({where:{id:req.body.id}});
      if(old){
        if(old.rootId||old.creator!==wallet||old.awardId!==req.params.award||old.organization!==req.params.organization||old.category!==req.body.category)return reply.code(409).send();
        return {operationId:old.operationId,wallet,state:(await tx.managementOperation.findUniqueOrThrow({where:{id:old.operationId!}})).state};
      }
      if(!(await uploadPolicy(tx,req.params.award))?.writeVersion)return reply.code(409).send({state:'EVIDENCE_WRITE_UNAVAILABLE'});
      const id=randomUUID(),transaction=new Transaction();
      transaction.setSender(wallet);
      transaction.moveCall({target:pkg+'::organization::check_management_intent',arguments:[transaction.object(state.authorityId),
        transaction.pure.u64(state.generation),transaction.pure.vector('u8',Buffer.from(id.replaceAll('-',''),'hex'))]});
      transaction.moveCall({target:pkg+'::evidence::create',arguments:[transaction.object(agreement.authorityId),transaction.object(state.authorityId),
        transaction.pure.u64(grant.nonce!),transaction.object.clock()]});
      await tx.managementOperation.create({data:{id,wallet,organization:req.params.organization,generation:state.generation,
        authorityId:state.authorityId,action:'evidence_create',transaction:await transaction.toJSON(),state:'UNSIGNED',scanCheckpoint:BigInt(state.checkpoint)}});
      await tx.evidenceUpload.create({data:{id:req.body.id,creator:wallet,category:req.body.category,awardId:req.params.award,
        organization:req.params.organization,agreement:agreement.authorityId,operationId:id}});
      await tx.$executeRaw`SELECT append_security_audit(${wallet},'evidence.prepared',${req.body.id})`;
      return {operationId:id,wallet,state:'UNSIGNED'};
    });
  });
  app.post<{Params:Params;Body:{versionId:string;id:string}}>(prefix+'/replace',{config,schema:{params,body:{type:'object',
    required:['versionId','id'],properties:{versionId:uuid,id:uuid}}}},async(req,reply)=>{
    const agreement=await binding(req.params);
    if(!agreement)return reply.code(404).send();
    return db.$transaction(async tx=>{
      const previous=await tx.evidenceVersion.findFirst({where:{id:req.body.versionId,awardId:req.params.award,
        organization:req.params.organization,agreement:agreement.authorityId,wallet:req.procurementWallet}});
      if(!previous)return reply.code(404).send();
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${previous.documentId},0))`;
      const root=await tx.evidenceUpload.findUniqueOrThrow({where:{id:previous.documentId}});
      const head=await tx.evidenceVersion.findFirst({where:{documentId:root.id},orderBy:{version:'desc'}});
      const confirmed=await tx.managementOperation.findFirst({where:{action:'evidence_record',manifestDigest:previous.manifestDigest,state:'STEP_CONFIRMED'}});
      if(!root.policyObject||root.creator!==req.procurementWallet||head?.id!==previous.id||!confirmed)return reply.code(409).send();
      const revision=previous.version+1;
      const existing=await tx.evidenceUpload.findUnique({where:{rootId_revision:{rootId:root.id,revision}}});
      if(existing)return {id:existing.id,revision};
      if(!(await uploadPolicy(tx,req.params.award))?.writeVersion)return reply.code(409).send({state:'EVIDENCE_WRITE_UNAVAILABLE'});
      await tx.evidenceUpload.create({data:{id:req.body.id,rootId:root.id,revision,previousDigest:previous.manifestDigest,
        category:root.category,creator:root.creator,organization:root.organization,agreement:root.agreement,awardId:root.awardId}});
      await tx.$executeRaw`SELECT append_security_audit(${root.creator},'evidence.replacement_prepared',${req.body.id})`;
      return {id:req.body.id,revision};
    });
  });
  app.post<{Params:Params;Body:{versionId:string}}>(prefix+'/record-version',{config,schema:{params,body:{
    type:'object',additionalProperties:false,required:['versionId'],properties:{versionId:uuid}}}},async(req,reply)=>{
    const agreement=await binding(req.params);
    if(!agreement)return reply.code(404).send();
    const wallet=req.procurementWallet!,state=req.procurementAuthority!;
    const grant=state.members.find(g=>g.wallet===wallet&&g.role===config.procurementRole&&g.scope===state.authorityId&&
      g.generation===state.generation&&g.status==='accepted'&&g.expiresAt>Date.now()&&(BigInt(g.permissions??0)&1n)===1n);
    if(!grant?.nonce)return reply.code(403).send();
    const pkg=process.env.SUI_TESTNET_EVIDENCE_PACKAGE_ID;
    if(!pkg||!packageId)return reply.code(503).send();
    return db.$transaction(async tx=>{
      const version=await tx.evidenceVersion.findFirst({where:{id:req.body.versionId,awardId:req.params.award,
        organization:req.params.organization,wallet,agreement:agreement.authorityId}});
      if(!version)return reply.code(404).send();
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${version.documentId},0))`;
      const upload=await tx.evidenceUpload.findFirst({where:{id:version.documentId,creator:wallet,organization:version.organization,
        agreement:version.agreement,awardId:version.awardId,category:version.category}});
      const replacement=version.version>1?await tx.evidenceUpload.findUnique({where:{rootId_revision:{rootId:version.documentId,revision:version.version}}}):null;
      if(version.version>1&&replacement?.previousDigest!==version.previousDigest)return reply.code(409).send();
      const storage=await tx.evidenceStorage.findUnique({where:{uploadId:replacement?.id??version.documentId}});
      if(!upload?.policyObject||!storage?.certifiedAt)return reply.code(409).send();
      const old=await tx.managementOperation.findFirst({where:{action:'evidence_record',manifestDigest:version.manifestDigest}});
      if(old)return {operationId:old.id,state:old.state};
      const selection=await tx.commercialSelection.findUniqueOrThrow({where:{awardId:version.awardId}});
      const terms=JSON.parse(Buffer.from(selection.canonicalBytes).toString('utf8')).terms;
      const context=await associatedData({packageId:pkg,agreementId:version.awardId,agreementVersion:1,eventId:version.id,
        artifactId:'A1',policyDigest:terms.evidencePolicyDigest});
      const id=randomUUID(),transaction=new Transaction();
      transaction.setSender(wallet);
      transaction.moveCall({target:pkg+'::organization::check_management_intent',arguments:[transaction.object(state.authorityId),
        transaction.pure.u64(state.generation),transaction.pure.vector('u8',Buffer.from(id.replaceAll('-',''),'hex'))]});
      transaction.moveCall({target:pkg+'::evidence::record',arguments:[transaction.object(upload.policyObject),transaction.object(state.authorityId),
        transaction.pure.u64(grant.nonce!),transaction.pure.vector('u8',Buffer.from(version.previousDigest?.slice(7)??'','hex')),
        transaction.pure.vector('u8',Buffer.from(version.manifestDigest.slice(7),'hex')),transaction.pure.vector('u8',context),transaction.object.clock()]});
      await tx.managementOperation.create({data:{id,organization:version.organization,wallet,generation:state.generation,
        authorityId:state.authorityId,action:'evidence_record',manifestDigest:version.manifestDigest,transaction:await transaction.toJSON(),
        state:'UNSIGNED',scanCheckpoint:BigInt(state.checkpoint)}});
      await tx.$executeRaw`SELECT append_security_audit(${wallet},'evidence.record.prepared',${id})`;
      return {operationId:id,state:'UNSIGNED'};
    });
  });
  app.post<{Params:Params;Body:{versionId:string;wallet:string;organization:string;expiresAt:string;revoke:boolean}}>(
    prefix+'/permission',{config,schema:{params,body:{type:'object',additionalProperties:false,
      required:['versionId','wallet','organization','revoke','expiresAt'],properties:{versionId:uuid,organization:uuid,
        wallet:{type:'string',pattern:'^0x[0-9a-f]{64}$'},revoke:{type:'boolean'},expiresAt:{type:'string',format:'date-time'}}}}},async(req,reply)=>{
      const agreement=await binding(req.params);
      if(!agreement)return reply.code(404).send();
      const input=req.body,owner=req.procurementAuthority!,wallet=req.procurementWallet!;
      const selection=await db.commercialSelection.findUniqueOrThrow({where:{awardId:req.params.award}});
      const rfq=await db.procurementRfq.findUniqueOrThrow({where:{id:selection.rfqId}});
      if(![rfq.buyer,selection.supplier].includes(input.organization))return reply.code(403).send();
      const member=owner.members.find(g=>g.wallet===wallet&&g.scope===owner.authorityId&&g.role===config.procurementRole&&
        g.generation===owner.generation&&g.status==='accepted'&&g.expiresAt>Date.now()&&(BigInt(g.permissions??0)&1n)===1n);
      if(!member?.nonce)return reply.code(403).send();
      const pkg=process.env.SUI_TESTNET_EVIDENCE_PACKAGE_ID;
      if(!pkg||!packageId)return reply.code(503).send();
      const recipient=await read?.(input.organization);
      if(!recipient||recipient.organization!==input.organization||recipient.network!=='sui:testnet'||recipient.packageId!==packageId||
        recipient.status!=='finalized'||recipient.checkpoint!==recipient.observedHead)return reply.code(503).send();
      const expiresAt=new Date(input.expiresAt);
      if(!input.revoke&&(!recipient.active||expiresAt.getTime()<=Date.now()||!recipient.members.some(g=>g.wallet===input.wallet&&
        g.generation===recipient.generation&&g.scope===recipient.authorityId&&g.status==='accepted'&&g.expiresAt>=expiresAt.getTime()&&
        g.role===(input.organization===rfq.buyer?'BUYER_APPROVER':'SUPPLIER_APPROVER')&&(BigInt(g.permissions??0)&1n)===1n)))return reply.code(403).send();
      return db.$transaction(async tx=>{
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${input.versionId},0))`;
        const version=await tx.evidenceVersion.findFirst({where:{id:input.versionId,organization:owner.organization,
          agreement:agreement.authorityId,awardId:req.params.award}});
        if(!version)return reply.code(404).send();
        const upload=await tx.evidenceUpload.findUniqueOrThrow({where:{id:version.documentId}});
        const recorded=await tx.managementOperation.findFirst({where:{action:'evidence_record',manifestDigest:version.manifestDigest,state:'STEP_CONFIRMED'}});
        if(!upload.policyObject||!recorded)return reply.code(409).send();
        const previous=await tx.evidencePermission.findFirst({where:{versionId:version.id,recipientOrganization:input.organization,
          wallet:input.wallet},orderBy:{createdAt:'desc'}});
        if(previous){
          const prior=await tx.managementOperation.findUniqueOrThrow({where:{id:previous.operationId}});
          if(!['FAILED','REJECTED','EXPIRED_UNSIGNED'].includes(prior.state)){
            if(previous.revoke===input.revoke&&(input.revoke||previous.expiresAt.getTime()===expiresAt.getTime()))return {operationId:prior.id,state:prior.state};
            if(!previous.confirmed||previous.revoke===input.revoke)return reply.code(409).send();
          }
        }
        const id=randomUUID(),transaction=new Transaction();
        transaction.setSender(wallet);
        transaction.moveCall({target:pkg+'::organization::check_management_intent',arguments:[transaction.object(owner.authorityId),
          transaction.pure.u64(owner.generation),transaction.pure.vector('u8',Buffer.from(id.replaceAll('-',''),'hex'))]});
        const args=input.revoke?[transaction.object(upload.policyObject),transaction.object(owner.authorityId),transaction.pure.u64(member.nonce!),
          transaction.pure.address(recipient.authorityId),transaction.pure.address(input.wallet)]:
          [transaction.object(upload.policyObject),transaction.object(agreement.authorityId),transaction.object(owner.authorityId),transaction.pure.u64(member.nonce!),
          transaction.object(recipient.authorityId),transaction.pure.address(input.wallet),transaction.pure.u64(expiresAt.getTime())];
        transaction.moveCall({target:pkg+'::evidence::'+(input.revoke?'revoke_version':'grant_version'),
          arguments:[...args,transaction.pure.u64(version.version),transaction.pure.vector('u8',Buffer.from(version.manifestDigest.slice(7),'hex')),transaction.object.clock()]});
        await tx.managementOperation.create({data:{id,organization:owner.organization,wallet,authorityId:owner.authorityId,generation:owner.generation,
          action:'evidence_permission',manifestDigest:version.manifestDigest,transaction:await transaction.toJSON(),state:'UNSIGNED',scanCheckpoint:BigInt(owner.checkpoint)}});
        await tx.evidencePermission.create({data:{operationId:id,documentId:upload.id,versionId:version.id,awardId:req.params.award,
          recipientOrganization:input.organization,recipientAuthority:recipient.authorityId,wallet:input.wallet,expiresAt,revoke:input.revoke}});
        await tx.$executeRaw`SELECT append_security_audit(${wallet},'evidence.permission.prepared',${id})`;
        return {operationId:id,state:'UNSIGNED'};
      });
  });
  app.post<{Params:Params;Body:{versionId:string;manifest:Record<string,unknown>}}>(prefix+'/retrieval-manifest',{config,schema:{params,
    body:{type:'object',required:['versionId','manifest'],additionalProperties:false,properties:{versionId:uuid,manifest:{type:'object'}}}}},
    async(req,reply)=>{
      const agreement=await binding(req.params);
      if(!agreement)return reply.code(404).send();
      const version=await db.evidenceVersion.findFirst({where:{id:req.body.versionId,awardId:req.params.award,organization:req.params.organization,
        agreement:agreement.authorityId,wallet:req.procurementWallet}});
      if(!version)return reply.code(404).send();
      const replacement=version.version>1?await db.evidenceUpload.findUnique({where:{rootId_revision:{rootId:version.documentId,revision:version.version}}}):null;
      if(version.version>1&&!replacement)return reply.code(409).send();
      const m=req.body.manifest,storage=await db.evidenceStorage.findUnique({where:{uploadId:replacement?.id??version.documentId}});
      const a=Array.isArray(m.artifacts)&&m.artifacts.length===1?m.artifacts[0]:null;
      if(!storage?.certifiedAt||m.schema!=='suiprocure.evidence.v1'||m.network!=='sui:testnet'||m.eventId!==version.id||
        m.agreementId!==version.awardId||m.packageId!==process.env.SUI_TESTNET_EVIDENCE_PACKAGE_ID||m.previousManifestDigest!==version.previousDigest||
        m.category!==version.category||m.agreementVersion!==1||typeof m.protectedBlobDigest!=='string'||!/^sha256:[a-f0-9]{64}$/.test(m.protectedBlobDigest)||
        a?.walrusBlobId!==storage.blobId||a.walrusBlobObjectId!==storage.objectId||a.ciphertextDigest!==storage.ciphertextDigest||
        !/^sha256:[a-f0-9]{64}$/.test(a.plaintextDigest)||a.artifactId!=='A1'||await manifestDigest(m)!==version.manifestDigest)return reply.code(409).send();
      const selection=await db.commercialSelection.findUniqueOrThrow({where:{awardId:version.awardId}});
      const policy=JSON.parse(Buffer.from(selection.canonicalBytes).toString('utf8')).terms.evidencePolicyDigest;
      const safe={schema:m.schema,network:m.network,agreementId:version.awardId,agreementVersion:1,eventId:version.id,packageId:m.packageId,
        previousManifestDigest:version.previousDigest,category:version.category,policy,protectedBlobDigest:m.protectedBlobDigest,
        artifacts:[{artifactId:'A1',plaintextDigest:a.plaintextDigest,ciphertextDigest:storage.ciphertextDigest,walrusBlobId:storage.blobId,
          walrusBlobObjectId:storage.objectId,certCheckpoint:storage.certifiedAt.toString(),expiryEpoch:a.expiryEpoch}]};
      if(!Number.isSafeInteger(a.expiryEpoch)||a.expiryEpoch<=0||!storage.endEpoch||a.expiryEpoch>storage.endEpoch||await manifestDigest(safe)!==version.manifestDigest)return reply.code(409).send();
      await db.evidenceRetrievalManifest.createMany({data:[{versionId:version.id,canonical:canonicalEvidence(safe)}],skipDuplicates:true});
      return {state:'RECORDED'};
    });
  app.post<{Params:Params}>(prefix+'/shared',{config,schema:{params}},async(req,reply)=>{
    const agreement=await binding(req.params);
    if(!agreement)return reply.code(404).send();
    const wallet=req.procurementWallet!,state=req.procurementAuthority!;
    const permissions=await db.evidencePermission.findMany({where:{awardId:req.params.award,recipientOrganization:req.params.organization,
      recipientAuthority:state.authorityId,wallet},orderBy:{createdAt:'desc'},distinct:['versionId']});
    const seal=evidenceSealConfig();
    if(!seal&&permissions.length)return reply.code(503).send();
    const rows=[];
    for(const p of permissions){
      if(!p.confirmed||p.revoke||p.expiresAt.getTime()<=Date.now())continue;
      const v=await db.evidenceVersion.findFirst({where:{documentId:p.documentId,agreement:agreement.authorityId},orderBy:{version:'desc'}});
      if(v?.id!==p.versionId)continue;
      const manifest=await db.evidenceRetrievalManifest.findUnique({where:{versionId:v.id}});
      if(!manifest)continue;
      const upload=await db.evidenceUpload.findUniqueOrThrow({where:{id:p.documentId}});
      const member=state.members.find(g=>g.wallet===wallet&&g.role===config.procurementRole&&g.scope===state.authorityId&&
        g.generation===state.generation&&g.status==='accepted'&&g.expiresAt>Date.now()&&(BigInt(g.permissions??0)&1n)===1n);
      if(!member?.nonce||!upload.policyObject)continue;
      rows.push({id:v.id,version:v.version,category:v.category,manifestDigest:v.manifestDigest,manifest:JSON.parse(manifest.canonical),
        document:upload.policyObject,organization:state.authorityId,agreement:agreement.authorityId,wallet,nonce:member.nonce,
        expiresAt:p.expiresAt,...seal});
    }
    return rows;
  });
  app.post<{Params:Params;Body:{versionId:string}}>(prefix+'/open-shared',{config,schema:{params,body:{
    type:'object',required:['versionId'],additionalProperties:false,properties:{versionId:uuid}}}},async(req,reply)=>{
    const agreement=await binding(req.params);
    if(!agreement)return reply.code(404).send();
    const version=await db.evidenceVersion.findFirst({where:{id:req.body.versionId,awardId:req.params.award,agreement:agreement.authorityId}});
    if(!version)return reply.code(404).send();
    const permission=await db.evidencePermission.findFirst({where:{versionId:version.id,recipientOrganization:req.params.organization,
      recipientAuthority:req.procurementAuthority!.authorityId,wallet:req.procurementWallet},orderBy:{createdAt:'desc'}});
    if(!permission?.confirmed||permission.revoke||permission.expiresAt.getTime()<=Date.now())return reply.code(403).send();
    const head=await db.evidenceVersion.findFirst({where:{documentId:version.documentId},orderBy:{version:'desc'}});
    if(head?.id!==version.id)return reply.code(409).send();
    await db.$executeRaw`SELECT append_security_audit(${req.procurementWallet},'evidence.open_requested',${version.id})`;
    return {state:'REQUEST_RECORDED'};
  });
  type StorageInput={id:string;blobId:string;rootHash:string;size:number;epochs:number;ciphertextDigest:string;certificate:string};
  for(const stage of ['purchase','certify'] as const){
    app.post<{Params:Params;Body:StorageInput}>(prefix+'/'+stage,{config,schema:{params,body:{type:'object',required:stage==='purchase'?
      ['id','blobId','rootHash','size','epochs','ciphertextDigest']:['id','certificate'],properties:{id:uuid,blobId:{type:'string',pattern:'^[A-Za-z0-9_-]{43}$'},
      rootHash:{type:'string',pattern:'^[A-Za-z0-9+/]{43}=$'},size:{type:'integer',minimum:1,maximum:2147483647},
      epochs:{type:'integer',minimum:1,maximum:53},ciphertextDigest:digest,certificate:{type:'string',minLength:1,maxLength:65536}}}}},async(req,reply)=>{
      const op=await binding(req.params);
      if(!op)return reply.code(404).send();
      const upload=await db.evidenceUpload.findFirst({where:{id:req.body.id,awardId:req.params.award,organization:req.params.organization,
        creator:req.procurementWallet,agreement:op.authorityId}});
      if(!upload||!(upload.policyObject||upload.rootId))return reply.code(409).send();
      const wallet=req.procurementWallet!,snapshot=req.procurementAuthority!;
      return db.$transaction(async tx=>{
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${upload.id},0))`;
        const old=await tx.evidenceStorage.findUnique({where:{uploadId:upload.id}});
        if(stage==='purchase'&&old&&(old.blobId!==req.body.blobId||old.ciphertextDigest!==req.body.ciphertextDigest||
          old.size!==req.body.size||old.epochs!==req.body.epochs||old.rootHash!==req.body.rootHash))return reply.code(409).send();
        if(!(await uploadPolicy(tx,req.params.award,upload,'resume'))?.writeVersion)return reply.code(409).send({state:'EVIDENCE_WRITE_UNAVAILABLE'});
        const existing=stage==='purchase'?old?.registerId:old?.certifyId;
        if(existing){const operation=await tx.managementOperation.findUniqueOrThrow({where:{id:existing}});
          return {operationId:existing,wallet,state:operation.state};}
        if(stage==='certify'&&!old?.objectId)return reply.code(409).send();
        const id=randomUUID();
        const transaction=stage==='purchase'?await storageProvider.purchase(req.body,wallet):await storageProvider.certify(old!,req.body.certificate,wallet);
        await tx.managementOperation.create({data:{id,wallet,organization:upload.organization,authorityId:snapshot.authorityId,generation:snapshot.generation,
          transaction,action:'storage_'+stage,state:'UNSIGNED',scanCheckpoint:BigInt(snapshot.checkpoint)}});
        if(stage==='purchase'){
          const {blobId,rootHash,size,epochs,ciphertextDigest}=req.body;
          await tx.evidenceStorage.create({data:{uploadId:upload.id,blobId,rootHash,size,epochs,ciphertextDigest,registerId:id}});
        }else await tx.evidenceStorage.update({where:{uploadId:upload.id},data:{certifyId:id}});
        await tx.$executeRaw`SELECT append_security_audit(${wallet},${'storage.'+stage+'.prepared'},${id})`;
        return {operationId:id,state:'UNSIGNED',wallet};
      },{timeout:60000});
    });
  }
  app.post<{Params:Params;Body:{id:string;endEpoch:number}}>(prefix+'/renew',{config,schema:{params,body:{
    type:'object',required:['id','endEpoch'],properties:{id:uuid,endEpoch:{type:'integer',minimum:1,maximum:2147483647}}}}},
    async(req,reply)=>{
      const agreement=await binding(req.params);
      if(!agreement)return reply.code(404).send();
      return db.$transaction(async tx=>{
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${req.body.id},0))`;
        const upload=await tx.evidenceUpload.findFirst({where:{id:req.body.id,awardId:req.params.award,organization:req.params.organization,
          creator:req.procurementWallet,agreement:agreement.authorityId}});
        if(!upload)return reply.code(404).send();
        const storage=await tx.evidenceStorage.findUnique({where:{uploadId:upload.id}});
        if(!storage?.certifiedAt||!storage.endEpoch)return reply.code(409).send();
        if(storage.renewId){
          const prior=await tx.managementOperation.findUniqueOrThrow({where:{id:storage.renewId}});
          if(storage.targetEpoch===req.body.endEpoch)return {operationId:prior.id,wallet:prior.wallet,state:prior.state};
          if(prior.state!=='STEP_CONFIRMED')return reply.code(409).send();
        }
        if(req.body.endEpoch<=storage.endEpoch)return reply.code(409).send();
        const wallet=req.procurementWallet!,snapshot=req.procurementAuthority!,id=randomUUID();
        const transaction=await storageProvider.renew(storage,req.body.endEpoch,wallet);
        await tx.managementOperation.create({data:{id,wallet,organization:upload.organization,authorityId:snapshot.authorityId,
          generation:snapshot.generation,transaction,action:'storage_renew',state:'UNSIGNED',scanCheckpoint:BigInt(snapshot.checkpoint)}});
        await tx.evidenceStorage.update({where:{uploadId:upload.id},data:{renewId:id,targetEpoch:req.body.endEpoch}});
        await tx.$executeRaw`SELECT append_security_audit(${wallet},'storage.renew.prepared',${id})`;
        return {operationId:id,wallet,state:'UNSIGNED'};
      },{timeout:60000});
    });
  app.post<{Params:Params;Body:{id:string;purpose?:'write'|'read'|'resume'}}>(prefix+'/encryption-config',{config,schema:{params,
    body:{type:'object',required:['id'],properties:{id:uuid,purpose:{enum:['write','read','resume']}}}}},async(req,reply)=>{
    const agreement=await binding(req.params);
    if(!agreement)return reply.code(404).send();
    const upload=await db.evidenceUpload.findFirst({where:{id:req.body.id,agreement:agreement.authorityId,
      organization:req.params.organization,awardId:req.params.award,creator:req.procurementWallet}});
    if(!upload||!(upload.policyObject||upload.rootId))return reply.code(409).send();
    const purpose=req.body.purpose??'write',pkg=process.env.SUI_TESTNET_EVIDENCE_PACKAGE_ID;
    const policy=await uploadPolicy(db,req.params.award,upload,purpose);
    if(!pkg||!policy)return reply.code(503).send();
    if(purpose!=='read'&&!policy.writeVersion)return reply.code(409).send({state:'EVIDENCE_WRITE_UNAVAILABLE'});
    const state=req.procurementAuthority!,wallet=req.procurementWallet!;
    const grant=state.members.find(g=>g.wallet===wallet&&g.role===config.procurementRole&&g.scope===state.authorityId&&
      g.generation===state.generation&&g.status==='accepted'&&g.expiresAt>Date.now()&&(BigInt(g.permissions??0)&1n)===1n);
    return {packageId:pkg,profile:policy.profile,servers:policy.servers,policyDigest:policy.policyDigest,
      legacyFirstEncryption:purpose==='write'&&policy.writeVersion==='independent-v1',
      reader:grant?{wallet,nonce:grant.nonce,organization:state.authorityId,agreement:agreement.authorityId}:null};
  });
  app.post<{Params:Params}>(prefix+'/uploads',{config,schema:{params}},async(req,reply)=>{
    if(!await binding(req.params))return reply.code(404).send();
    const uploads=await db.evidenceUpload.findMany({where:{awardId:req.params.award,organization:req.params.organization},orderBy:{createdAt:'desc'}});
    const operations=await db.managementOperation.findMany({where:{id:{in:uploads.flatMap(u=>u.operationId?[u.operationId]:[])}},select:{id:true,state:true}});
    const stores=await db.evidenceStorage.findMany({where:{uploadId:{in:uploads.map(u=>u.id)}}});
    const versions=await db.evidenceVersion.findMany({where:{documentId:{in:uploads.map(u=>u.id)},organization:req.params.organization,
      awardId:req.params.award},orderBy:{version:'desc'},select:{id:true,documentId:true,manifestDigest:true,version:true}});
    const records=await db.managementOperation.findMany({where:{action:'evidence_record',organization:req.params.organization,
      manifestDigest:{in:versions.map(v=>v.manifestDigest)}},select:{id:true,state:true,manifestDigest:true}});
    const versionIds=versions.map(v=>v.id);
    const observations=await db.securityAudit.findMany({where:{objectId:{in:versionIds},action:'evidence.open_requested'},
      select:{actor:true,objectId:true,occurredAt:true},orderBy:{sequence:'desc'}});
    const portable=await db.evidenceRetrievalManifest.findMany({where:{versionId:{in:versionIds}},select:{versionId:true}});
    return uploads.map(u=>({...u,policyObject:u.policyObject??uploads.find(root=>root.id===u.rootId)?.policyObject??null,versions:versions.filter(v=>v.documentId===(u.rootId??u.id)&&v.version===u.revision).map(v=>({...v,
      portable:portable.some(m=>m.versionId===v.id),openRequests:observations.filter(o=>o.objectId===v.id),registration:records.find(r=>r.manifestDigest===v.manifestDigest)??null})),storage:stores.filter(s=>s.uploadId===u.id).map(s=>({...s,certifiedAt:s.certifiedAt?.toString()}))[0],state:operations.find(o=>o.id===u.operationId)?.state??'UNRESOLVED'}));
  });
  app.post<{Params:Params}>(prefix+'/history',{config,schema:{params}},async(req,reply)=>{
    if(!await binding(req.params))return reply.code(404).send();
    return db.evidenceVersion.findMany({where:{awardId:req.params.award,organization:req.params.organization},orderBy:{createdAt:'desc'},
      select:{id:true,documentId:true,version:true,category:true,previousDigest:true,manifestDigest:true,createdAt:true,wallet:true}});
  });
  app.post<{Params:Params;Body:Draft}>(prefix+'/attest',{config,schema:{params,body:{type:'object',additionalProperties:false,
    required:['id','documentId','category','version','previousDigest','manifestDigest','expiresAt'],properties}}},async(req,reply)=>{
    const op=await binding(req.params);
    if(!op)return reply.code(404).send();
    const {signature,...draft}=req.body;
    const expiry=Date.parse(draft.expiresAt);
    if(expiry<=Date.now()||expiry>Date.now()+300000)return reply.code(409).send();
    const statement='suiprocure.evidence.attestation.v1\n'+canonicalEvidence({...draft,action:'ATTEST_EVIDENCE',
      network:'sui:testnet',packageId,agreement:op.authorityId,awardId:req.params.award,organization:req.params.organization,
      wallet:req.procurementWallet,role:config.procurementRole});
    if(!signature)return {statement};
    try{await verifyPersonalMessageSignature(statement,signature,{offline:true,address:req.procurementWallet!});}catch{return reply.code(403).send();}
    return db.$transaction(async tx=>{
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${draft.documentId},0))`;
      const upload=await tx.evidenceUpload.findFirst({where:{
        ...(draft.version===1?{id:draft.documentId,rootId:null}:{rootId:draft.documentId}),
        revision:draft.version,creator:req.procurementWallet,agreement:op.authorityId,awardId:req.params.award,
        organization:req.params.organization,category:draft.category,previousDigest:draft.previousDigest
      }});
      if(!upload)return reply.code(409).send();
      const head=await tx.evidenceVersion.findFirst({where:{documentId:draft.documentId},orderBy:{version:'desc'}});
      if(expiry<=Date.now()||(head&&(head.organization!==req.params.organization||head.awardId!==req.params.award))||
        draft.version!==(head?.version??0)+1||draft.previousDigest!==(head?.manifestDigest??null))return reply.code(409).send();
      const saved=await tx.evidenceVersion.createMany({data:[{id:draft.id,documentId:draft.documentId,version:draft.version,category:draft.category,
        previousDigest:draft.previousDigest,manifestDigest:draft.manifestDigest,awardId:req.params.award,organization:req.params.organization,
        agreement:op.authorityId,wallet:req.procurementWallet!,statement,signature}],skipDuplicates:true});
      if(!saved.count)return reply.code(409).send();
      await tx.$executeRaw`SELECT append_security_audit(${req.procurementWallet},'evidence.attested',${draft.id})`;
      return {state:'ATTESTED',storage:'UNVERIFIED',id:draft.id};
    });
  });
 }
}
