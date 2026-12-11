import {randomBytes,createHash} from 'node:crypto';
import {PrismaClient} from '@prisma/client';
import {Ed25519Keypair} from '@mysten/sui/keypairs/ed25519';
import {expect,it} from 'vitest';
import {qualificationConfig,credentialMessage,governedReader} from '../src/qualificationRegistry.js';
import {buildApp} from '../src/app.js';

it.skipIf(process.env.M2_DB_TEST!=='1')('admits a scoped issuer, verifies a signed credential and enforces suspension and revocation',async()=>{
  const url=new URL(process.env.DATABASE_URL!);
  if(url.hostname!=='127.0.0.1'||!/^\/suiprocure_m2_test(?:_[0-9]+)?$/.test(url.pathname))throw Error('Dedicated DB required');
  const db=new PrismaClient();
  const governance=new Ed25519Keypair(),issuer=new Ed25519Keypair();
  const buyer='00000000-0000-7000-8000-000000000001',supplier='00000000-0000-7000-8000-000000000002';
  const env={SUI_TESTNET_PACKAGE_ID:'0x'+'1'.repeat(64),QUALIFICATION_MODE:'synthetic-testnet',
    QUALIFICATION_TESTNET_GOVERNANCE:governance.toSuiAddress(),QUALIFICATION_BUYER_POLICIES:JSON.stringify({[buyer]:{category:'produce',limitMist:'50'}})};
  const previous={...process.env};Object.assign(process.env,env);
  const app=buildApp();
  try{
    const trust=qualificationConfig(process.env)!;
    expect(qualificationConfig({...process.env,NODE_ENV:'production'})).toBeUndefined();
    const tokens:string[]=[];
    for(const key of [governance,issuer]){
      const token=randomBytes(32).toString('hex');tokens.push(token);
      await db.walletSession.create({data:{tokenHash:createHash('sha256').update(token).digest('hex'),wallet:key.toSuiAddress(),
        requestedOrganization:buyer,expiresAt:new Date(Date.now()+60000)}});
    }
    const post=(who:number,path:string,payload:object)=>app.inject({method:'POST',url:'/v1/auth/qualifications/'+path,
      payload,headers:{origin:'http://localhost:3000',cookie:'__Host-suiprocure='+tokens[who]}});
    const admission={issuer:issuer.toSuiAddress(),category:'produce',state:'ACTIVE'};
    expect((await post(1,'issuers',admission)).statusCode).toBe(403);
    expect((await post(0,'issuers',admission)).statusCode).toBe(200);
    const record={realm:trust.realm,id:'00000000-0000-7000-8000-'+randomBytes(6).toString('hex'),
      issuer:issuer.toSuiAddress(),category:'produce',buyer,supplier,profile:'Fictional co-op',
      evidenceDigest:'1'.repeat(64),expiresAt:new Date(Date.now()+60000)};
    const {signature}=await issuer.signPersonalMessage(new TextEncoder().encode(credentialMessage(record)));
    const {issuer:_,realm:__,...fields}=record;
    expect((await post(1,'issue',{...fields,signature,profile:'changed'})).statusCode).toBe(403);
    expect((await post(1,'issue',{...fields,signature})).statusCode).toBe(200);
    expect((await post(1,'issue',{...fields,signature})).statusCode).toBe(409);
    const read=governedReader(db,trust)!;
    const scope={buyer,supplier,rfqId:'fictional'};
    expect(await read(scope)).toMatchObject({evidenceId:record.id,approvalLimitMist:'50'});
    expect((await post(0,'issuers',{...admission,state:'SUSPENDED'})).statusCode).toBe(200);
    expect(await read(scope)).toBeNull();
    expect((await post(0,'issuers',admission)).statusCode).toBe(200);
    expect((await post(1,'revoke',{id:record.id})).statusCode).toBe(200);
    expect(await read(scope)).toBeNull();
  }finally{await app.close();await db.$disconnect();for(const key of Object.keys(env)){
    if(previous[key]===undefined)delete process.env[key];else process.env[key]=previous[key];}}
});
