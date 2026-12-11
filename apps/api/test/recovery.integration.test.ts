import { PrismaClient } from '@prisma/client';
import { SuiGraphQLClient } from '@mysten/sui/graphql';
import { Transaction,TransactionDataBuilder } from '@mysten/sui/transactions';
import { expect,it } from 'vitest';
import { prepareManagement } from '../src/management.js';
import { reconcileOperation } from '../src/receipt.js';

it.skipIf(process.env.M1_LOGIN_TEST!=='1')('recovers pending receipts after restart and audits concurrent finalization once',async()=>{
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
  const first=new PrismaClient();
  await first.managementOperation.create({data:{id:prepared.operationId!,transaction:prepared.transaction!,organization:state.organization,
    action:'accept_rotation',authorityId:id(6),generation:'1',wallet:id(8),state:'PENDING',digest:TransactionDataBuilder.getDigestFromBytes(bytes)}});
  await first.$disconnect();
  const db=new PrismaClient();
  try{
    const pending=await db.managementOperation.findUniqueOrThrow({where:{id:prepared.operationId!}});
    let available=false;
    const provider=new SuiGraphQLClient({network:'testnet',url:'https://fixture.invalid',fetch:async()=>{
      if(!available) throw new Error('Test outage');
      return Response.json({data:{genesis:{digest:'test'},transaction:{transactionBcs:Buffer.from(bytes).toString('base64'),
        effects:{status:'SUCCESS',checkpoint:{sequenceNumber:10},objectChanges:{nodes:[{outputState:{address:id(6),version:3}}]}}}}});
    }});
    const run=()=>reconcileOperation(db,pending,async()=>state,'test',provider);
    await expect(run()).rejects.toThrow();
    expect((await db.managementOperation.findUniqueOrThrow({where:{id:pending.id}})).state).toBe('PENDING');
    available=true;
    // Force the audit insert to fail after the operation update in this transaction.
    // A scoped constraint affects only this randomly generated operation ID.
    const constraint = 'test_rollback_'+pending.id.replaceAll('-','');
    await db.$executeRawUnsafe('ALTER TABLE "SecurityAudit" ADD CONSTRAINT "'+constraint+
      '" CHECK ("objectId" <> '+ "'"+pending.id+"') NOT VALID");
    try {
      await expect(run()).rejects.toThrow();
      expect((await db.managementOperation.findUniqueOrThrow({where:{id:pending.id}})).state).toBe('PENDING');
    } finally {
      await db.$executeRawUnsafe('ALTER TABLE "SecurityAudit" DROP CONSTRAINT "'+constraint+'"');
    }
    await Promise.all([run(),run()]);
    expect((await db.managementOperation.findUniqueOrThrow({where:{id:pending.id}})).state).toBe('CONFIRMED_AND_PROJECTED');
    expect(await db.securityAudit.count({where:{objectId:pending.id,action:'CONFIRMED_AND_PROJECTED'}})).toBe(1);
  }finally{await db.$disconnect();}
});
