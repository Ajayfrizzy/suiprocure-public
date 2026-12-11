import Fastify from 'fastify';
import type {PrismaClient} from '@prisma/client';
import {afterEach,expect,it,vi} from 'vitest';
import {committeeV1,historicalPolicyDigest,independentServers} from '@suiprocure/contracts';
import {evidenceRoutes} from '../src/evidence';

afterEach(()=>vi.unstubAllEnvs());

it.each(['committee-v1','independent-v1'])('uses server-owned upload history under %s',async profile=>{
  vi.stubEnv('SUI_TESTNET_SEAL_PROFILE',profile);
  vi.stubEnv('SUI_TESTNET_SEAL_SERVER_IDS',profile===committeeV1.version?committeeV1.objectId:independentServers.join(','));
  vi.stubEnv('SUI_TESTNET_EVIDENCE_PACKAGE_ID','0x'+'1'.repeat(64));
  const id='00000000-0000-7000-8000-000000000001',wallet='0x'+'2'.repeat(64);
  const upload={id,creator:wallet,awardId:id,organization:id,agreement:'agreement',revision:2,rootId:id,
    policyObject:'document',createdAt:new Date('2026-12-07')};
  let stored=false,complete=false,policy=historicalPolicyDigest;
  const findVersion=vi.fn(async()=>complete?{id}:null);
  const storage={findUnique:vi.fn(async()=>stored?{uploadId:id}:null)};
  const db={
    $executeRaw:vi.fn(),$transaction:(run:(tx:unknown)=>Promise<unknown>)=>run(db),
    commercialSelection:{findUnique:async()=>({rfqId:id}),findUniqueOrThrow:async()=>({
      canonicalBytes:Buffer.from(JSON.stringify({terms:{evidencePolicyDigest:policy}}))})},
    procurementRfq:{findUniqueOrThrow:async()=>({id,buyer:id})},
    managementOperation:{findFirst:async()=>({authorityId:'agreement'})},
    evidenceUpload:{findFirst:async()=>upload,findUnique:async()=>null,findUniqueOrThrow:async()=>upload},
    evidenceVersion:{findUnique:findVersion,findFirst:async()=>({id,documentId:id,version:1})},
    evidenceStorage:storage,
  };
  const app=Fastify();
  app.addHook('preHandler',async req=>{
    Object.assign(req,{procurementWallet:wallet,procurementAuthority:{authorityId:'authority',generation:0,
      members:[{wallet,role:'BUYER_APPROVER',scope:'authority',generation:0,status:'accepted',expiresAt:Date.now()+60000,permissions:1,nonce:'1'}]}});
  });
  evidenceRoutes(app,db as unknown as PrismaClient,'package');
  const post=(route:string,payload:object)=>app.inject({method:'POST',url:'/procurement/'+id+'/buyer/awards/'+id+'/evidence/'+route,payload});
  const config=(purpose:string)=>post('encryption-config',{id,purpose});
  try{
    expect((await post('prepare-document',{id,category:'COMMERCIAL_DOCUMENT'})).statusCode).toBe(409);
    expect((await post('replace',{id,versionId:id})).statusCode).toBe(409);
    expect((await config('write')).json().legacyFirstEncryption).toBe(true);
    expect(findVersion).toHaveBeenCalledWith({where:{documentId_version:{documentId:id,version:2}}});
    stored=true;
    expect((await config('write')).statusCode).toBe(409);
    expect((await config('resume')).statusCode).toBe(200);
    stored=false;complete=true;
    expect((await config('write')).statusCode).toBe(409);
    expect((await config('resume')).statusCode).toBe(409);
    expect((await config('read')).statusCode).toBe(200);
    complete=false;upload.createdAt=new Date('2026-12-08T08:20:17.547Z');
    expect((await post('encryption-config',{id,legacyFirstEncryption:true,createdAt:'2020-01-01'})).statusCode).toBe(409);
    expect((await post('purchase',{id,blobId:'a'.repeat(43),rootHash:'a'.repeat(43)+'=',size:42,epochs:14,
      ciphertextDigest:'sha256:'+'0'.repeat(64)})).statusCode).toBe(409);
    expect((await post('certify',{id,certificate:'fixture'})).json().state).toBe('EVIDENCE_WRITE_UNAVAILABLE');
    upload.createdAt=new Date('2026-12-07');policy='sha256:'+'0'.repeat(64);
    expect((await config('write')).statusCode).toBe(409);
    policy=committeeV1.policyDigest;
    expect((await config('write')).statusCode).toBe(profile===committeeV1.version?200:409);
  }finally{await app.close();}
});
