import { PrismaClient } from '@prisma/client';
import { SuiGraphQLClient } from '@mysten/sui/graphql';
import { Transaction,TransactionDataBuilder } from '@mysten/sui/transactions';
import { expect,it } from 'vitest';
import { prepareManagement } from '../src/management.js';
import { authorityLayout } from '../src/registry.js';
import { bcs } from '@mysten/sui/bcs';
import {spawn,type ChildProcess} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

it.skipIf(process.env.M1_LOGIN_TEST!=='1')('recovers a lost callback across killed and restarted API processes',async()=>{
  const url=new URL(process.env.DATABASE_URL!);
  if(url.hostname!=='127.0.0.1'||!/^\/suiprocure_m1_login_test_\d+$/.test(url.pathname)) throw new Error('Disposable DB required');
  const id=(n:number)=>'0x'+n.toString(16).padStart(64,'0');
  const state={organization:'00000000-0000-7000-8000-000000000001',packageId:id(5),authorityId:id(6),controller:id(7),
    active:true,members:[],network:'sui:testnet' as const,rotation:id(8),generation:'1',status:'finalized' as const,
    checkpoint:'10',observedHead:'10',version:3};
  const prepared=await prepareManagement(state,id(8),{action:'accept_rotation',generation:'1'});
  const data=Transaction.from(prepared.transaction!).getData();
  for(const [index,input] of data.inputs.entries()) if(input.UnresolvedObject) data.inputs[index]={
    $kind:'Object',Object:{$kind:'SharedObject',SharedObject:{objectId:input.UnresolvedObject.objectId,initialSharedVersion:'1',mutable:true}}};
  const tx=Transaction.from(JSON.stringify(data));
  tx.setGasBudget(1000);tx.setGasPrice(1);tx.setGasPayment([{objectId:id(10),version:'1',digest:'1'.repeat(32)}]);
  const bytes=await tx.build();

  const db=new PrismaClient();
  const dir=await mkdtemp(join(tmpdir(),'suiprocure-restart-'));
  const fixturePath=join(dir,'provider.json');
  const registry=id(13);
  const object=(address:string,type:string,bytes:string)=>({address,version:3,owner:{__typename:'Shared'},
    asMoveObject:{contents:{type:{repr:state.packageId+'::organization::'+type},bcs:bytes}}});
  const authority=authorityLayout.serialize({id:state.authorityId,registry_id:registry,owner:id(8),rotation:null,
    commitment:new Uint8Array(32),generation:'2',active:true,guardians:[id(1),id(2),id(3)],
    guardian_policy_digest:new Uint8Array(32),cancellation_controller:id(8),recovery:null,next_nonce:'0',
    grants:{id:id(14),size:'0'}}).toBase64();
  const fixture={available:true,pkg:state.packageId,authority:state.authorityId,registryObject:object(registry,'Registry',''),
    authorityObject:object(state.authorityId,'Authority',authority),binding:bcs.Address.serialize(state.authorityId).toBase64(),
    transaction:{transactionBcs:Buffer.from(bytes).toString('base64'),digest:TransactionDataBuilder.getDigestFromBytes(bytes)}};
  const operationId=prepared.operationId!;
  let child:ChildProcess|undefined;
  const start=()=>{child=spawn(process.execPath,['--import','./test/fixtures/restart-provider.mjs','dist/main.js'],{
    env:{...process.env,API_HOST:'127.0.0.1',API_PORT:'43918',M1_PROVIDER_FIXTURE:fixturePath,SUI_TESTNET_PACKAGE_ID:state.packageId,
      SUI_TESTNET_REGISTRY_ID:registry,SUI_TESTNET_GENESIS_DIGEST:'A'.repeat(44)},stdio:'ignore'});};
  const terminate=async()=>{if(child && child.exitCode===null && child.signalCode===null){
    const closed=once(child,'exit');child.kill('SIGKILL');await closed;}};
  const lookup=()=>db.managementOperation.findUniqueOrThrow({where:{id:operationId}});
  const waitFor=async(expected:string)=>{for(let i=0;i<120;i++){
    if((await lookup()).state===expected)return;
    await new Promise(r=>setTimeout(r,100));}throw new Error('State timeout: '+expected);};
  try {
    await db.managementOperation.create({data:{id:operationId,transaction:prepared.transaction!,organization:state.organization,
      action:'accept_rotation',authorityId:state.authorityId,generation:'1',wallet:id(8),state:'POSSIBLY_SUBMITTED',scanCheckpoint:9n}});
    await writeFile(fixturePath,JSON.stringify(fixture));start();await waitFor('PENDING');await terminate();
    await writeFile(fixturePath,JSON.stringify({...fixture,available:false}));start();
    await new Promise(r=>setTimeout(r,1200));expect((await lookup()).state).toBe('PENDING');
    // Hold the audit table while the worker updates the operation and attempts its audit insert.
    await db.$transaction(async gate=>{
      await gate.$executeRawUnsafe('LOCK TABLE "SecurityAudit" IN SHARE MODE');
      await writeFile(fixturePath,JSON.stringify(fixture));
      let blocked=false;
      for(let i=0;i<120 && !blocked;i++){
        const waiters=await gate.$queryRaw<Array<{blocked:boolean}>>`SELECT EXISTS(
          SELECT 1 FROM pg_locks WHERE relation='"SecurityAudit"'::regclass AND NOT granted
        ) AS blocked`;
        blocked=waiters[0]!.blocked;
        if(!blocked)await new Promise(r=>setTimeout(r,100));
      }
      expect(blocked).toBe(true);
      await terminate();
    },{timeout:20000});
    expect((await lookup()).state).toBe('PENDING');
    expect(await db.securityAudit.count({where:{objectId:operationId}})).toBe(0);
    start();await waitFor('CONFIRMED_AND_PROJECTED');await terminate();
    start();await new Promise(r=>setTimeout(r,1200));
    expect(await db.securityAudit.count({where:{objectId:operationId,action:'CONFIRMED_AND_PROJECTED'}})).toBe(1);
  }finally{await terminate();await db.$disconnect();}
},30000);
