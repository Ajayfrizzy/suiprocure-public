import {amendmentRelease} from './amendments.js';
import {declarationRelease,declarationRoutes} from './declarations.js';
import {canVote,panelCase,panelCaseRoutes} from './panelCases.js';
import {permitDisputeRelease} from './dispute.js';
import {arbitratorRoutes,refreshCandidate} from './arbitrator.js';
import {readRatificationLimit} from './ratificationLimit.js';
import {agreementTransaction,fulfillmentTransaction} from './agreement.js';
import type {ProcurementEvidenceReader} from './qualification.js';
import {governedReader,qualificationRoutes,qualificationConfig} from './qualificationRegistry.js';
import {procurement} from './procurement.js';
import {prepareRegistration,type RegistrationInput} from './registration.js';
import { prepareManagement, type ManagementRequest } from './management.js';
import { createHash, randomBytes } from 'node:crypto';
import { Prisma, PrismaClient, type WalletChallenge } from '@prisma/client';
import { verifyPersonalMessageSignature } from '@mysten/sui/verify';
import type { FastifyInstance } from 'fastify';
import { readConfig } from './config.js';

const address = '^0x[0-9a-f]{64}$';
const orgId = '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';
const digest = (value: string) => createHash('sha256').update(value).digest('hex');

export function loginMessage(challenge: WalletChallenge) {
  // Fixed, sorted ASCII field names and string values form this schema's JCS encoding.
  const payload = JSON.stringify({
    action: 'LOGIN', expiresAt: challenge.expiresAt.toISOString(), network: 'sui:testnet',
    nonce: challenge.nonce, organization: challenge.organization, origin: challenge.origin,
    packageId: challenge.packageId, version: '1', wallet: challenge.wallet,
  });
  return 'Sign in to SuiProcure\n' + payload + '\nSHA-256 ' + digest('suiprocure.login.v1\n' + payload);
}

import { organizationView, type AuthorityReader } from './organization.js';

export function registerLogin(app: FastifyInstance, readAuthority?: AuthorityReader, readEvidence?: ProcurementEvidenceReader) {
  const db = new PrismaClient();
  app.addHook('onClose', async () => db.$disconnect());
  const origin = readConfig().webOrigin;
  const packageId = process.env.SUI_TESTNET_PACKAGE_ID;
  app.addHook('preHandler', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (request.headers.origin !== origin) return reply.code(403).send();
    if (!packageId || !new RegExp(address).test(packageId)) return reply.code(503).send();
  });
  app.post<{Body: {wallet: string; organization: string}}>('/challenge', {
    schema: {body: {type: 'object', required: ['wallet','organization','network'], properties: {
      wallet: {type:'string', pattern:address}, organization:{type:'string',pattern:orgId},
      network:{const:'sui:testnet'},
    }}},
  }, async (request, reply) => {
    const bucket = digest(request.ip);
    const allowed = await db.$queryRaw<Array<{count:number}>>`
      INSERT INTO "ChallengeLimit" ("key","window","count")
      VALUES (${bucket}, statement_timestamp(), 1)
      ON CONFLICT ("key") DO UPDATE SET
        "window" = CASE WHEN "ChallengeLimit"."window" <= statement_timestamp() - interval '1 minute'
          THEN statement_timestamp() ELSE "ChallengeLimit"."window" END,
        "count" = CASE WHEN "ChallengeLimit"."window" <= statement_timestamp() - interval '1 minute'
          THEN 1 ELSE "ChallengeLimit"."count" + 1 END
      WHERE "ChallengeLimit"."count" < 20 OR "ChallengeLimit"."window" <= statement_timestamp() - interval '1 minute'
      RETURNING "count"`;
    if (!allowed.length) return reply.header('Retry-After','60').code(429).send();
    const challenge = await db.walletChallenge.create({data:{
      wallet:request.body.wallet, organization:request.body.organization, origin, packageId:packageId!,
      nonce:randomBytes(32).toString('hex'), expiresAt:new Date(Date.now()+300_000),
    }});
    return {nonce:challenge.nonce, message:loginMessage(challenge)};
  });
  app.post<{Body:{nonce:string;signature:string}}>('/verify', {
    schema:{body:{type:'object',required:['nonce','signature'],properties:{
      nonce:{type:'string',pattern:'^[0-9a-f]{64}$'}, signature:{type:'string',maxLength:8192},
    }}},
  }, async (request,reply) => {
    const challenge = await db.walletChallenge.findUnique({where:{nonce:request.body.nonce}});
    if (!challenge || challenge.origin !== origin || challenge.packageId !== packageId ||
        challenge.expiresAt.getTime() <= Date.now()) return reply.code(401).send();
    try {
      await verifyPersonalMessageSignature(loginMessage(challenge), request.body.signature,
        {offline:true,address:challenge.wallet});
    } catch { return reply.code(401).send(); }
    const token = randomBytes(32).toString('hex');
    const accepted = await db.$transaction(async tx => {
      const consumed = await tx.walletChallenge.deleteMany({where:{
        nonce:challenge.nonce, expiresAt:{gt:new Date()},
      }});
      if (!consumed.count) return false;
      await tx.walletSession.create({data:{tokenHash:digest(token),wallet:challenge.wallet,
        requestedOrganization:challenge.organization,expiresAt:new Date(Date.now()+3_600_000)}});
      await tx.serviceAuditEvent.create({data:{kind:'wallet.login',details:{
        wallet:challenge.wallet, organization:challenge.organization,
      }}});
      await tx.$executeRaw`SELECT append_security_audit(${challenge.wallet}, 'wallet.login', ${challenge.nonce})`;
      return true;
    });
    if (!accepted) return reply.code(401).send();
    return reply.header('Set-Cookie','__Host-suiprocure='+token+'; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=3600').code(204).send();
  });
  function tokenHash(cookie?: string) {
    const value = cookie?.split(';').map(part => part.trim()).find(part => part.startsWith('__Host-suiprocure='));
    const token = value?.slice('__Host-suiprocure='.length);
    return token && /^[0-9a-f]{64}$/.test(token) ? digest(token) : undefined;
  }

  declarationRoutes(app,db,tokenHash,readAuthority);
  panelCaseRoutes(app,db,tokenHash,readAuthority);
  arbitratorRoutes(app,db,tokenHash);
  const trust=qualificationConfig(process.env);
  app.register(async routes=>qualificationRoutes(routes,db,trust,tokenHash),{prefix:'/qualifications'});
  app.register(async routes=>procurement(routes,db,readAuthority,tokenHash,packageId,readEvidence??governedReader(db,trust),trust));
  app.post('/session', async (request, reply) => {
    const hash = tokenHash(request.headers.cookie);
    if (!hash) return reply.code(401).send();
    const session = await db.walletSession.findFirst({
      where: {tokenHash:hash, expiresAt:{gt:new Date()}}, select:{wallet:true,expiresAt:true},
    });
    if (!session) return reply.code(401).send();
    return session;
  });

  app.post<{Params:{organization:string}}>('/organizations/:organization', {
    schema:{params:{type:'object',properties:{organization:{type:'string',pattern:orgId}}}},
  }, async (request,reply) => {
    const hash = tokenHash(request.headers.cookie);
    if (!hash) return reply.code(401).send();
    const session = await db.walletSession.findFirst({where:{tokenHash:hash,expiresAt:{gt:new Date()}}});
    if (!session) return reply.code(401).send();
    let snapshot;
    try { snapshot = await readAuthority?.(request.params.organization); }
    catch { return reply.code(503).send({state:'AWAITING_VERIFICATION'}); }
    const view = organizationView(snapshot ?? null, request.params.organization, session.wallet, packageId!, Date.now());
    if(view.body.state==='FINALIZED'){
      const contactPreference=await db.organizationContactPreference.findUnique({where:{organization:request.params.organization},
        select:{channel:true,email:true}});
      return {...view.body,contactPreference:contactPreference??{channel:'workspace',email:null}};
    }
    return reply.code(view.status).send(view.body);
  });

  app.post<{Params:{organization:string};Body:{channel:'workspace'|'email';email?:string}}>('/organizations/:organization/contact-preference',{
    schema:{params:{type:'object',properties:{organization:{type:'string',pattern:orgId}}},
      body:{type:'object',additionalProperties:false,required:['channel'],properties:{
        channel:{enum:['workspace','email']},email:{type:'string',format:'email',maxLength:254}}}}
  },async(req,reply)=>{
    const hash=tokenHash(req.headers.cookie);
    const session=hash&&await db.walletSession.findFirst({where:{tokenHash:hash,expiresAt:{gt:new Date()}}});
    if(!session)return reply.code(401).send();
    const organization=req.params.organization;
    let snapshot;
    try{snapshot=await readAuthority?.(organization);}catch{return reply.code(503).send();}
    const view=organizationView(snapshot??null,organization,session.wallet,packageId!,Date.now());
    if(view.status!==200)return reply.code(view.status).send();
    if(view.body.state!=='FINALIZED'||view.body.role!=='ORG_OWNER')return reply.code(403).send();
    if((req.body.channel==='email')!==Boolean(req.body.email))return reply.code(400).send();
    const preference={channel:req.body.channel,email:req.body.email??null};
    return db.organizationContactPreference.upsert({where:{organization},create:{organization,...preference},update:preference,
      select:{channel:true,email:true}});
  });

  app.post<{Params:{organization:string};Body:{awardId:string;nonce:string}}>('/organizations/:organization/ratification-limit',{
    schema:{body:{type:'object',required:['awardId','nonce'],properties:{awardId:{type:'string',pattern:orgId},nonce:{type:'string',pattern:'^(0|[1-9][0-9]{0,19})$'}}}}
  },async(req,reply)=>{
    const token=tokenHash(req.headers.cookie);
    const session=token&&await db.walletSession.findFirst({where:{tokenHash:token,expiresAt:{gt:new Date()}}});
    if(!session)return reply.code(401).send();
    try{
      const snapshot=await readAuthority?.(req.params.organization);
      if(!snapshot||snapshot.organization!==req.params.organization||snapshot.packageId!==packageId||snapshot.controller!==session.wallet)return reply.code(403).send();
      return await readRatificationLimit(snapshot,req.body.nonce,req.body.awardId);
    }catch{return reply.code(503).send();}
  });
  app.post<{Params:{organization:string};Body:ManagementRequest}>('/organizations/:organization/prepare', {
    schema:{params:{type:'object',properties:{organization:{type:'string',pattern:orgId}}},
      body:{type:'object',required:['action','generation'],properties:{action:{type:'string'},generation:{type:'string'}}}},
  }, async (request,reply) => {
    const hash = tokenHash(request.headers.cookie);
    if (!hash) return reply.code(401).send();
    const session = await db.walletSession.findFirst({where:{tokenHash:hash,expiresAt:{gt:new Date()}}});
    if (!session) return reply.code(401).send();
    let snapshot;
    try { snapshot = await readAuthority?.(request.params.organization); }
    catch { return reply.code(503).send({state:'AWAITING_VERIFICATION'}); }
    if (!snapshot || snapshot.organization !== request.params.organization || snapshot.packageId !== packageId ||
      snapshot.network !== 'sui:testnet') return reply.code(503).send({state:'AWAITING_VERIFICATION'});
    const result = await prepareManagement(snapshot,session.wallet,request.body);
    if (result.operationId && result.transaction) {
      if (!await db.walletSession.count({where:{tokenHash:hash,expiresAt:{gt:new Date()}}})) return reply.code(401).send();
      await db.managementOperation.create({data:{id:result.operationId,organization:snapshot.organization,
        wallet:session.wallet,authorityId:snapshot.authorityId,generation:snapshot.generation,
        scanCheckpoint:BigInt(snapshot.checkpoint),state:'UNSIGNED',action:request.body.action,transaction:result.transaction}});
    }
    const {transaction:unreleased,...prepared} = result;
    return reply.code(result.status).send(prepared);
  });

  app.post<{Body:RegistrationInput}>('/registration/prepare', {schema:{body:{type:'object',required:['action','organization'],
    properties:{action:{enum:['request','registrar','verifier','complete']},organization:{type:'string'}}}}},async(request,reply)=>{
    const hash=tokenHash(request.headers.cookie);
    if(!hash)return reply.code(401).send();
    const session=await db.walletSession.findFirst({where:{tokenHash:hash,expiresAt:{gt:new Date()}}});
    if(!session)return reply.code(401).send();
    try {
      const {review,...operation}=await prepareRegistration(request.body,session.wallet);
      if(session.expiresAt.getTime()<=Date.now())return reply.code(401).send();
      await db.managementOperation.create({data:operation});
      return {operationId:operation.id,wallet:operation.wallet,review};
    } catch {return reply.code(409).send({state:'REGISTRATION_UNVERIFIED'});}
  });

  app.post<{Body:{before?:string}}>('/operations', {
    schema:{body:{type:'object',properties:{before:{type:'string',format:'uuid'}}}},
  }, async (request,reply) => {
    const hash=tokenHash(request.headers.cookie);
    if (!hash) return reply.code(401).send();
    const session=await db.walletSession.findFirst({where:{tokenHash:hash,expiresAt:{gt:new Date()}}});
    if (!session) return reply.code(401).send();
    const before=request.body.before;
    const cursor=before && await db.managementOperation.findFirst({where:{wallet:session.wallet,id:before}});
    if (before && !cursor) return reply.code(404).send();
    const operations=await db.managementOperation.findMany({
      where:{wallet:session.wallet},orderBy:[{createdAt:'desc'},{id:'desc'}],take:26,
      ...(cursor ? {cursor:{id:cursor.id},skip:1}:{}),
      select:{id:true,organization:true,authorityId:true,createdAt:true,action:true,state:true,digest:true},
    });
    const page=operations.slice(0,25);
    return {wallet:session.wallet,operations:page,next:operations.length>25?page[24]!.id:null};
  });

  app.post<{Params:{id:string};Body:{digest?:string;canceled?:boolean;release?:boolean}}>('/operations/:id', {
    schema:{params:{type:'object',properties:{id:{type:'string',format:'uuid'}}},
      body:{type:'object',properties:{digest:{type:'string',pattern:'^[1-9A-HJ-NP-Za-km-z]{43,44}$'},canceled:{type:'boolean'},release:{type:'boolean'}}}},
  }, async (request,reply) => {
    const hash = tokenHash(request.headers.cookie);
    if (!hash) return reply.code(401).send();
    const session = await db.walletSession.findFirst({where:{tokenHash:hash,expiresAt:{gt:new Date()}}});
    if (!session) return reply.code(401).send();
    const where = {id:request.params.id,wallet:session.wallet};
    const {digest,canceled,release} = request.body;
    if(release) {
      if(digest || canceled)return reply.code(400).send();
      const existing=await db.managementOperation.findFirst({where});
      if(existing?.action==='panel_declaration'&&!await declarationRelease(db,existing,readAuthority))return reply.code(409).send();
      if(existing?.action.startsWith('arbitrator_')){
        try{if((await refreshCandidate(db,existing)).transaction!==existing.transaction)return reply.code(409).send();}
        catch{return reply.code(403).send();}
      }
      if(existing?.action==='dispute_cast'){
        try{
          const row=await db.disputeOperation.findUniqueOrThrow({where:{id:existing.id}});
          const {c}=await panelCase(db,row,session.wallet,readAuthority);
          if(!canVote(c,session.wallet)||String(c.round)!==existing.generation)return reply.code(403).send();
        }catch{return reply.code(403).send();}
      }else if(existing?.action.startsWith('dispute_')&&!await permitDisputeRelease(db,existing,readAuthority))return reply.code(403).send();
      if(existing?.action.startsWith('amendment_')&&!await amendmentRelease(db,existing,readAuthority))return reply.code(403).send();
      if(existing?.action.startsWith('finance_')){
        const op=await db.financialOperation.findUniqueOrThrow({where:{id:existing.id}});
        const authority=await readAuthority?.(existing.organization);
        const role=['offer','payout','consent'].includes(op.stage)?'SUPPLIER_APPROVER':'BUYER_APPROVER';
        if(!authority||authority.network!=='sui:testnet'||authority.packageId!==process.env.SUI_TESTNET_PACKAGE_ID||
          !authority.active||authority.status!=='finalized'||authority.checkpoint!==authority.observedHead||
          authority.organization!==existing.organization||authority.generation!==existing.generation||authority.authorityId!==existing.authorityId)return reply.code(403).send();
        const current=authority.members.filter(g=>g.wallet===session.wallet&&g.role===role&&g.status==='accepted'&&g.generation===authority.generation&&g.expiresAt>Date.now());
        if(!current.some(g=>g.scope===authority.authorityId&&(BigInt(g.permissions??0)&2n)===2n)||
          (op.stage==='fund'&&!current.some(g=>g.scope===op.agreement&&(BigInt(g.permissions??0)&4n)===4n&&BigInt(g.remainingMist??0)>=BigInt(op.principal))))return reply.code(403).send();
      }
      if(existing?.action.startsWith('delivery_')){
        const op=await db.deliveryOperation.findUniqueOrThrow({where:{id:existing.id}});
        const authority=await readAuthority?.(existing.organization);
        if(op.requestExpiry&&Number(op.requestExpiry)<=Date.now())return reply.code(409).send();
        const role=op.stage==='dispatch'?'SUPPLIER_APPROVER':op.stage==='receive'?'RECEIVING_OFFICER':['inspect','consent_reinspection'].includes(op.stage)?'INSPECTOR':
          ['request_reinspection','challenge','submit_evidence'].includes(op.stage)&&(await db.commercialSelection.findUniqueOrThrow({where:{awardId:op.awardId}})).supplier===existing.organization?'SUPPLIER_APPROVER':'BUYER_APPROVER';
        if(!authority||authority.network!=='sui:testnet'||authority.packageId!==process.env.SUI_TESTNET_PACKAGE_ID||
          authority.organization!==existing.organization||authority.authorityId!==existing.authorityId||authority.generation!==existing.generation||
          !authority.active||authority.status!=='finalized'||authority.checkpoint!==authority.observedHead||
          !authority.members.some(g=>g.wallet===session.wallet&&g.role===role&&g.scope===(op.stage==='dispatch'?authority.authorityId:op.agreement)&&
            g.status==='accepted'&&g.generation===authority.generation&&g.expiresAt>Date.now()&&(BigInt(g.permissions??0)&1n)===1n))return reply.code(403).send();
      }
      if(existing?.rfqId && existing.manifestDigest){
        try{return await db.$transaction(async tx=>{
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${existing.rfqId},0))`;
          const fresh=existing.action.startsWith('fulfillment_')?await fulfillmentTransaction(tx,existing.rfqId!,existing.manifestDigest!,existing.action==='fulfillment_propose'?'supplier':'buyer',existing.organization,session.wallet,readAuthority,existing.transaction):await agreementTransaction(tx,existing.rfqId!,existing.manifestDigest!,existing.action==='agreement_propose'?'supplier':'buyer',
            existing.organization,session.wallet,readAuthority,readEvidence??governedReader(db,trust));
          if(fresh.transaction!==existing.transaction||fresh.generation!==existing.generation||session.expiresAt.getTime()<=Date.now())throw Error('Authority changed');
          const updated=await tx.managementOperation.updateMany({where:{...where,state:'UNSIGNED',createdAt:{gt:new Date(Date.now()-300000)}},
            data:{state:'POSSIBLY_SUBMITTED',scanCheckpoint:fresh.scanCheckpoint}});
          if(!updated.count)throw Error('Already released');
          await tx.commercialSelection.update({where:{manifestDigest:existing.manifestDigest!},data:{ratificationStarted:true}});
          await tx.$executeRaw`SELECT append_security_audit(${session.wallet},'agreement.released',${existing.id})`;
          return {transaction:existing.transaction,wallet:existing.wallet};
        });}catch{return reply.code(409).send({state:'RELEASE_UNAVAILABLE'});}
      }
      const updated=await db.managementOperation.updateMany({where:{...where,state:'UNSIGNED',
        createdAt:{gt:new Date(Date.now()-300000)}},data:{state:'POSSIBLY_SUBMITTED'}});
      if(!updated.count)return reply.code(409).send();
      const op=await db.managementOperation.findFirstOrThrow({where});
      return {transaction:op.transaction,wallet:op.wallet};
    }
    if(canceled && await db.managementOperation.count({where:{...where,rfqId:{not:null}}}))return reply.code(409).send();
    if (digest && canceled) return reply.code(400).send();
    if (digest || canceled) {
      try {
        await db.managementOperation.updateMany({where:{...where,state:{in:['POSSIBLY_SUBMITTED','UNRESOLVED','AWAITING_SIGNATURE']}},
          data:digest ? {digest,state:'PENDING'} : {state:'CANCELED'}});
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return reply.code(409).send();
        throw error;
      }
    }
    const op = await db.managementOperation.findFirst({where});
    if (!op) return reply.code(404).send();
    if (digest && op.digest !== digest) return reply.code(409).send();
    return {state:op.state,objectId:op.authorityId,digest:op.digest,checkpoint:op.checkpoint?.toString()};
  });

  app.post('/logout', async (request, reply) => {
    const hash = tokenHash(request.headers.cookie);
    if (hash) await db.$transaction(async tx => {
      const removed = await tx.$queryRaw<Array<{wallet:string}>>`DELETE FROM "WalletSession" WHERE "tokenHash" = ${hash} RETURNING wallet`;
      for (const session of removed) {
        await tx.$executeRaw`SELECT append_security_audit(${session.wallet}, 'wallet.logout', ${session.wallet})`;
      }
    });
    return reply.header('Set-Cookie','__Host-suiprocure=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0').code(204).send();
  });
}
