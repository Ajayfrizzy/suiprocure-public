import {syntheticGovernanceAllowed} from './hostedRealm.js';
import {createHash} from 'node:crypto';
import type {FastifyInstance} from 'fastify';
import type {BusinessCredential,PrismaClient} from '@prisma/client';
import {verifyPersonalMessageSignature} from '@mysten/sui/verify';
import {canonical} from './commercial.js';
import type {ProcurementEvidenceReader} from './qualification.js';

const wallet='^0x[0-9a-f]{64}$';
const org='^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';
const category='^[a-z][a-z0-9_-]{0,47}$';
const pattern=(value:string)=>({type:'string',pattern:value});
const body=(properties:Record<string,unknown>)=>({type:'object',additionalProperties:false,required:Object.keys(properties),properties});
type Policy={category:string;limitMist:string};
export function qualificationConfig(env:NodeJS.ProcessEnv){
  const governance=env.QUALIFICATION_TESTNET_GOVERNANCE, pkg=env.SUI_TESTNET_PACKAGE_ID;
  if(!syntheticGovernanceAllowed(env)||env.QUALIFICATION_MODE!=='synthetic-testnet'||!governance||!pkg||
    !new RegExp(wallet).test(governance)||!new RegExp(wallet).test(pkg)||
    [env.SUI_TESTNET_REGISTRAR,env.SUI_TESTNET_VERIFIER].includes(governance))return;
  const policies=new Map<string,Policy>();
  try{
    for(const [buyer,entry] of Object.entries(JSON.parse(env.QUALIFICATION_BUYER_POLICIES??''))){
      const p=entry as Policy;
      if(!new RegExp(org).test(buyer)||!new RegExp(category).test(p.category)||typeof p.limitMist!=='string'||
        !/^(0|[1-9][0-9]{0,19})$/.test(p.limitMist)||BigInt(p.limitMist)>18446744073709551615n)return;
      policies.set(buyer,p);
    }
  }catch{return;}
  if(!policies.size)return;
  return {governance,realm:'synthetic-testnet/'+pkg+'/'+governance,policies,
    excluded:[governance,env.SUI_TESTNET_REGISTRAR,env.SUI_TESTNET_VERIFIER]};
}
type Config=ReturnType<typeof qualificationConfig>;
type Credential=Pick<BusinessCredential,'realm'|'id'|'issuer'|'category'|'supplier'|'buyer'|'profile'|'evidenceDigest'|'expiresAt'>;
export function credentialMessage(c:Credential){
  return 'suiprocure.business-qualification.v1\n'+canonical({realm:c.realm,id:c.id,issuer:c.issuer,category:c.category,
    supplier:c.supplier,buyer:c.buyer,profile:c.profile,evidenceDigest:c.evidenceDigest,expiresAt:c.expiresAt.toISOString()});
}
async function authenticated(c:Credential,signature:string){
  try{await verifyPersonalMessageSignature(credentialMessage(c),signature,{offline:true,address:c.issuer});return true;}
  catch{return false;}
}
export function governedReader(db:PrismaClient,config:Config):ProcurementEvidenceReader|undefined{
  if(!config)return;
  return async scope=>{
    const policy=config.policies.get(scope.buyer);
    if(!policy)return null;
    const rows=await db.businessCredential.findMany({where:{realm:config.realm,buyer:scope.buyer,supplier:scope.supplier,
      category:policy.category,revoked:false,expiresAt:{gt:new Date()}},orderBy:[{expiresAt:'desc'},{id:'asc'}]});
    for(const row of rows){
      const issuer=await db.qualificationIssuer.findUnique({where:{realm_wallet_category:{realm:config.realm,wallet:row.issuer,category:row.category}}});
      if(issuer?.state!=='ACTIVE'||config.excluded.includes(row.issuer)||!await authenticated(row,row.signature))continue;
      return {...scope,evidenceId:row.id,credentialIssuer:row.issuer,issuerAuthorized:true,integrityVerified:true,
        attributionVerified:true,accessAuthorized:true,revoked:false,validFrom:0,expiresAt:row.expiresAt.getTime(),
        approvalLimitMist:policy.limitMist};
    }
    return null;
  };
}
export function qualificationRoutes(app:FastifyInstance,db:PrismaClient,config:Config,tokenHash:(cookie?:string)=>string|undefined){
  app.addHook('preHandler',async(req,reply)=>{
    if(!config)return reply.code(503).send();
    const token=tokenHash(req.headers.cookie);
    const session=token&&await db.walletSession.findFirst({where:{tokenHash:token,expiresAt:{gt:new Date()}}});
    if(!session)return reply.code(401).send();
    req.procurementWallet=session.wallet;
  });
  app.post<{Body:{issuer:string;category:string;state:string}}>('/issuers',{schema:{body:body({
    issuer:pattern(wallet),category:pattern(category),state:{enum:['ACTIVE','SUSPENDED','REVOKED']}})}},async(req,reply)=>{
    const {issuer,category,state}=req.body;
    if(req.procurementWallet!==config!.governance||config!.excluded.includes(issuer))return reply.code(403).send();
    const key={realm:config!.realm,wallet:issuer,category};
    return db.$transaction(async tx=>{
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${issuer},0))`;
      const old=await tx.qualificationIssuer.findUnique({where:{realm_wallet_category:key}});
      if(old?.state==='REVOKED'||old?.state===state||(!old&&state!=='ACTIVE'))return reply.code(409).send();
      await tx.qualificationIssuer.upsert({where:{realm_wallet_category:key},create:{...key,state},update:{state}});
      await tx.$executeRaw`SELECT append_security_audit(${req.procurementWallet},${'qualification.issuer.'+state},${canonical(key)})`;
      return {state};
    });
  });
  app.post<{Body:Omit<Credential,'realm'|'issuer'|'expiresAt'>&{expiresAt:string;signature:string}}>('/issue',{schema:{body:body({
    id:pattern(org),category:pattern(category),supplier:pattern(org),buyer:pattern(org),profile:{type:'string',minLength:1,maxLength:160},
    evidenceDigest:pattern('^[a-f0-9]{64}$'),expiresAt:{type:'string',format:'date-time'},signature:{type:'string',maxLength:8192}})}},async(req,reply)=>{
    const {signature,...fields}=req.body;
    const credential={...fields,realm:config!.realm,issuer:req.procurementWallet!,expiresAt:new Date(fields.expiresAt)};
    if(config!.excluded.includes(credential.issuer)||!await authenticated(credential,signature))return reply.code(403).send();
    return db.$transaction(async tx=>{
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${credential.issuer},0))`;
      const issuer=await tx.qualificationIssuer.findUnique({where:{realm_wallet_category:{realm:credential.realm,wallet:credential.issuer,category:credential.category}}});
      if(issuer?.state!=='ACTIVE')return reply.code(403).send();
      if(credential.expiresAt.getTime()<=Date.now())return reply.code(400).send();
      const inserted=await tx.businessCredential.createMany({data:[{...credential,signature}],skipDuplicates:true});
      if(!inserted.count)return reply.code(409).send();
      const digest=createHash('sha256').update(credentialMessage(credential)).digest('hex');
      await tx.$executeRaw`SELECT append_security_audit(${credential.issuer},'qualification.issued',${digest})`;
      return {id:credential.id,digest};
    });
  });
  app.post<{Body:{id:string}}>('/revoke',{schema:{body:body({id:pattern(org)})}},async(req,reply)=>db.$transaction(async tx=>{
    const changed=await tx.businessCredential.updateMany({where:{realm:config!.realm,id:req.body.id,revoked:false,
      ...(req.procurementWallet===config!.governance?{}:{issuer:req.procurementWallet!})},data:{revoked:true}});
    if(!changed.count)return reply.code(404).send();
    await tx.$executeRaw`SELECT append_security_audit(${req.procurementWallet},'qualification.revoked',${req.body.id})`;
    return {revoked:true};
  }));
}
