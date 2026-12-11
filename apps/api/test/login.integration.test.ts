import { randomUUID } from 'node:crypto';
import { Ed25519Keypair } from '@mysten/sui/keypairs/ed25519';
import { PrismaClient } from '@prisma/client';
import { expect, it, vi } from 'vitest';
import { reconcile } from '../src/projection.js';
import { buildApp } from '../src/app.js';

const enabled = process.env.M1_LOGIN_TEST === '1';
it.skipIf(!enabled)('binds login to origin and chain and atomically consumes one signed nonce', async () => {
  const url = new URL(process.env.DATABASE_URL!);
  if (url.hostname !== '127.0.0.1' || !/^\/suiprocure_m1_login_test(?:_[0-9]+)?$/.test(url.pathname)) {
    throw new Error('Dedicated local login database required');
  }
  process.env.SUI_TESTNET_PACKAGE_ID = '0x' + '1'.repeat(64);
  const db = new PrismaClient();

  const key = Ed25519Keypair.fromSecretKey(new Uint8Array(32).fill(29));
  const wallet = key.toSuiAddress();
  const organization = randomUUID().replace(/^(.{14})./, (_, prefix: string) => prefix + '7');
  const otherOrganization = '00000000-0000-7000-8000-000000000002';
  const otherWallet = Ed25519Keypair.fromSecretKey(new Uint8Array(32).fill(30)).toSuiAddress();
  // Synthetic finalized chain snapshots, confined to this integration test.
  const member = {wallet, role:'AUDITOR', scope:organization,generation:'1',
    expiresAt:Date.now()+60000,status:'accepted' as 'accepted'|'revoked'};
  const snapshot = {organization, packageId:process.env.SUI_TESTNET_PACKAGE_ID!,
    network:'sui:testnet' as const, authorityId:organization, generation:'1', checkpoint:'10',
    observedHead:'10',status:'finalized' as const,active:true,controller:otherWallet,members:[member]};
  const app = buildApp(async id => id === organization ? snapshot : {
    ...snapshot,organization:otherOrganization,authorityId:'second-fictional-authority',members:[],
  });
  const origin = 'http://localhost:3000';
  const challenge = (network = 'sui:testnet', requestOrigin = origin) => app.inject({
    remoteAddress:organization, method:'POST', url:'/v1/auth/challenge', headers:{origin:requestOrigin}, payload:{wallet, organization, network},
  });
  try {
    expect((await challenge('sui:mainnet')).statusCode).toBe(400);
    expect((await challenge('sui:testnet','https://other.invalid')).statusCode).toBe(403);
    const reply = await challenge();
    expect(reply.statusCode).toBe(200);
    const {nonce,message} = reply.json();
    const sign = async (text:string) => (await key.signPersonalMessage(new TextEncoder().encode(text))).signature;
    const verify = (signature:string, challengeNonce = nonce) => app.inject({
      method:'POST',url:'/v1/auth/verify',headers:{origin},payload:{nonce:challengeNonce,signature},
    });
    expect((await verify(await sign(message.replace('sui:testnet','sui:mainnet')))).statusCode).toBe(401);
    const signature = await sign(message);
    const attempts = await Promise.all([verify(signature),verify(signature)]);
    expect(attempts.map(result => result.statusCode).sort()).toEqual([204,401]);
    expect(await db.walletSession.count({where:{wallet,requestedOrganization:organization}})).toBe(1);
    expect(await db.serviceAuditEvent.count({where:{kind:'wallet.login',details:{path:['organization'],equals:organization}}})).toBe(1);
    const cookie = String(attempts.find(result => result.statusCode === 204)!.headers['set-cookie']).split(';')[0]!;
    const sessionRequest = (path: string) => app.inject({method:'POST', url:'/v1/auth/'+path, headers:{origin,cookie}});
    expect((await sessionRequest('session')).json()).toMatchObject({wallet});
    expect((await sessionRequest('session')).json()).not.toHaveProperty('organization');
    const setContact=(org:string,payload:object)=>app.inject({method:'POST',url:'/v1/auth/organizations/'+org+'/contact-preference',headers:{origin,cookie},payload});
    const preference={channel:'email',email:'buyer@example.invalid'};
    expect((await setContact(organization,preference)).statusCode).toBe(403);
    snapshot.controller=wallet;
    expect((await setContact(organization,preference)).json()).toEqual(preference);
    expect((await sessionRequest('organizations/'+organization)).json().contactPreference).toEqual(preference);
    expect((await setContact(organization,{channel:'workspace'})).json()).toEqual({channel:'workspace',email:null});
    snapshot.controller=otherWallet;
    expect((await setContact(otherOrganization,preference)).statusCode).toBe(403);
    const projected = {...snapshot,registry:'synthetic-registry',version:1,checkpointDigest:'synthetic-10',
      members:[{...member,nonce:'0'}]};
    await Promise.all([reconcile(db,projected),reconcile(db,projected)]);
    expect(await db.securityAudit.count({where:{action:'registry.reconcile',objectId:{startsWith:organization+'/'}}})).toBe(1);
    await reconcile(db,{...projected,checkpoint:'11',observedHead:'11',checkpointDigest:'synthetic-11',version:2,members:[]});
    await expect(reconcile(db,projected)).rejects.toThrow('Conflicting');
    const restored = await db.authorityProjection.findUniqueOrThrow({where:{organization}});
    expect(restored.version).toBe(2n);
    expect(restored.snapshot).toMatchObject({members:[]});
    const persisted = await db.managementOperation.create({data:{id:randomUUID(),organization,wallet,authorityId:organization,
      generation:'1',action:'accept',transaction:'synthetic transaction',state:'UNSIGNED'}});
    const release=()=>app.inject({method:'POST',url:'/v1/auth/operations/'+persisted.id,headers:{origin,cookie},payload:{release:true}});
    const releases=await Promise.all([release(),release()]);
    expect(releases.map(r=>r.statusCode).sort()).toEqual([200,409]);
    expect((await db.managementOperation.findUniqueOrThrow({where:{id:persisted.id}})).state).toBe('POSSIBLY_SUBMITTED');
    const fixedNow=Date.now();
    vi.spyOn(Date,'now').mockReturnValue(fixedNow);
    try {
      for(const age of [299999,300000]){
        const expiring=await db.managementOperation.create({data:{id:randomUUID(),organization,wallet,authorityId:organization,
          generation:'1',action:'accept',transaction:'test',state:'UNSIGNED',createdAt:new Date(fixedNow-age)}});
        const reply=await app.inject({method:'POST',url:'/v1/auth/operations/'+expiring.id,headers:{origin,cookie},payload:{release:true}});
        expect(reply.statusCode).toBe(age===299999?200:409);
      }
    }finally{vi.restoreAllMocks();}
    const history=await app.inject({method:'POST',url:'/v1/auth/operations',headers:{origin,cookie},payload:{}});
    expect(history.json().operations).toContainEqual(expect.objectContaining({id:persisted.id,state:'POSSIBLY_SUBMITTED'}));
    expect(history.body).not.toContain('synthetic transaction');
    const view = () => sessionRequest('organizations/'+organization);
    expect((await view()).json()).toMatchObject({role:'AUDITOR',state:'FINALIZED'});
    expect((await view()).json()).not.toHaveProperty('members');
    expect((await sessionRequest('organizations/'+otherOrganization)).statusCode).toBe(403);
    snapshot.observedHead = '11';
    expect((await view()).statusCode).toBe(503);
    snapshot.checkpoint = '11';
    snapshot.generation = '2';
    expect((await view()).statusCode).toBe(403);
    member.generation = '2';
    member.status = 'revoked';
    expect((await view()).statusCode).toBe(403);
    await db.walletSession.updateMany({where:{wallet,requestedOrganization:organization},data:{expiresAt:new Date()}});
    expect((await view()).statusCode).toBe(401);
    expect((await sessionRequest('logout')).statusCode).toBe(204);
    expect((await sessionRequest('session')).statusCode).toBe(401);
    const audit = await db.securityAudit.findMany({orderBy:{sequence:'desc'},take:2});
    expect(audit[0]?.previousHash).toBe(audit[1]?.recordHash);
    const expired = (await challenge()).json();
    await db.walletChallenge.update({where:{nonce:expired.nonce},data:{expiresAt:new Date(0)}});
    expect((await verify(await sign(expired.message),expired.nonce)).statusCode).toBe(401);
    for (let i = 0; i < 18; i++) expect((await challenge()).statusCode).toBe(200);
    expect((await challenge()).statusCode).toBe(429);
  } finally {
    await app.close();
    await db.$disconnect();
  }
});
