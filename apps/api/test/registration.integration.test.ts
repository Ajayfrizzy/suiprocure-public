import {PrismaClient} from '@prisma/client';
import {SuiGraphQLClient} from '@mysten/sui/graphql';
import {Transaction,TransactionDataBuilder} from '@mysten/sui/transactions';
import {bcs} from '@mysten/sui/bcs';
import {it,expect,vi} from 'vitest';
import {prepareRegistration,requestLayout,testnetGenesis} from '../src/registration.js';
import {registryReader,authorityLayout} from '../src/registry.js';
import {reconcile} from '../src/projection.js';
import {reconcileOperation} from '../src/receipt.js';
import {id,env,org,hex,expiresMs,client} from './fixtures/registration.js';

it.skipIf(process.env.M1_LOGIN_TEST!=='1')('reconciles all four synthetic registration stages through PostgreSQL and the registry reader',async()=>{
 const url=new URL(process.env.DATABASE_URL!);
 if(url.hostname!=='127.0.0.1'||!/^\/suiprocure_m1_login_test_\d+$/.test(url.pathname))throw Error('Disposable database required');
 for(const [key,value] of Object.entries(env))vi.stubEnv(key,value);
 const db=new PrismaClient();
 const guardians=[7,8,9].map(id),people=[1,2,3].map(hex);
 const prefix=id(2)+'::organization::';
 let binding=false;
 const object=(address:string,name:string,bytes:string)=>({address,version:4,owner:{__typename:'Shared'},
   asMoveObject:{contents:{type:{repr:prefix+name},bcs:bytes}}});
 const authority=object(id(10),'Authority',authorityLayout.serialize({id:id(10),registry_id:id(1),owner:id(5),rotation:null,
   commitment:Buffer.from(hex(4),'hex'),generation:'1',active:true,guardians,guardian_policy_digest:Buffer.from(hex(5),'hex'),
   cancellation_controller:id(5),recovery:null,next_nonce:'0',grants:{id:id(11),size:'0'}}).toBase64());
 const chain=new SuiGraphQLClient({network:'testnet',url:'https://synthetic.invalid',fetch:async(_,init)=>{
   const {variables:v}=JSON.parse(String(init?.body));
   const data=v.pkg?{checkpoint:{sequenceNumber:24,timestamp:new Date().toISOString(),digest:'A'.repeat(44)},
     genesis:{digest:testnetGenesis},packageVersions:{nodes:[{address:id(2),version:1}]}}:
     v.reg?{object:{...object(id(1),'Registry',''),dynamicField:binding?{name:{type:{repr:'vector<u8>'},bcs:v.name.bcs},
       value:{type:{repr:'0x2::object::ID'},bcs:bcs.Address.serialize(id(10)).toBase64()}}:null}}:
     v.id===id(10)?{object:authority}:{address:{dynamicFields:{nodes:[],pageInfo:{hasNextPage:false,endCursor:null}}}};
   return Response.json({data});
 }});
 const read=registryReader({packageId:id(2),registry:id(1),genesis:testnetGenesis},chain);
 const project=async(uuid:string)=>{const snapshot=await read(uuid);await reconcile(db,snapshot);return snapshot;};
 try{
  for(const [index,action] of ['request','registrar','verifier','complete'].entries()){
   const body={action,organization:org,requestId:index?id(6):undefined,guardians,people,expiresMs,commitment:hex(4),guardianPolicy:hex(5)};
   const signer=id([5,3,4,5][index]!);
   if(index)await expect(prepareRegistration(body,id(99),env,client(action))).rejects.toThrow();
   if(action==='request'){
     await expect(prepareRegistration({...body,expiresMs:'1'},signer,env,client(action))).rejects.toThrow();
     await expect(prepareRegistration({...body,people:[hex(1),hex(1),hex(2)]},signer,env,client(action))).rejects.toThrow();
   }
   if(action==='registrar')await expect(prepareRegistration(body,signer,env,client('verifier'))).rejects.toThrow();
   const {review,...prepared}=await prepareRegistration(body,signer,env,client(action));
   await db.managementOperation.create({data:prepared});
   const tx=Transaction.from(prepared.transaction).getData();
   for(const [i,input] of tx.inputs.entries())if(input.UnresolvedObject)tx.inputs[i]={$kind:'Object',Object:{
     $kind:'SharedObject',SharedObject:{objectId:input.UnresolvedObject.objectId,initialSharedVersion:'1',mutable:true}}};
   const built=Transaction.from(JSON.stringify(tx));built.setGasBudget(1000);built.setGasPrice(1);
   built.setGasPayment([{objectId:id(12),version:String(await db.managementOperation.count()),digest:'1'.repeat(32)}]);
   const bytes=await built.build();
   const op=await db.managementOperation.update({where:{id:prepared.id},data:{digest:TransactionDataBuilder.getDigestFromBytes(bytes),state:'PENDING'}});
   let finalized=false;
   const inputs=tx.inputs;
   const nonce=index?Buffer.alloc(32):bcs.vector(bcs.u8()).fromBase64(inputs[6]!.Pure!.bytes);
   const request=object(id(6),'DevelopmentRequest',requestLayout.serialize({id:id(6),registry:id(1),
     network:Buffer.from('sui:testnet:4c78adac:synthetic'),version:'1',nonce,expires_ms:expiresMs,
     organization:Buffer.from(org.replaceAll('-',''),'hex'),controller:id(5),commitment:Buffer.from(hex(4),'hex'),
     guardians,people:people.map(x=>Buffer.from(x,'hex')),guardian_policy_digest:Buffer.from(hex(5),'hex'),
     registrar_signed:index>=1,verifier_signed:index>=2}).toBase64());
   const original=request.asMoveObject.contents.bcs;
   const provider=new SuiGraphQLClient({network:'testnet',url:'https://synthetic.invalid',fetch:async()=>Response.json({data:{
     genesis:{digest:testnetGenesis},transaction:{transactionBcs:Buffer.from(bytes).toString('base64'),effects:{status:'SUCCESS',
       checkpoint:finalized?{sequenceNumber:21+index}:null,objectChanges:{nodes:[{outputState:index===3?authority:request}]}}}}})});
   const run=()=>reconcileOperation(db,op,project,testnetGenesis,provider);
   expect(await run()).toBe('PENDING');finalized=true;
   if(index===0){
     const changed=requestLayout.fromBase64(original);changed.commitment=Array(32).fill(99);
     request.asMoveObject.contents.bcs=requestLayout.serialize(changed).toBase64();
     expect(await run()).toBe('PENDING');request.asMoveObject.contents.bcs=original;
   }
   if(index===1){
     const constraint='registration_'+op.id.replaceAll('-','');
     await db.$executeRawUnsafe('ALTER TABLE "SecurityAudit" ADD CONSTRAINT "'+constraint+'" CHECK ("objectId" <> '+ "'"+op.id+"') NOT VALID");
     try{await expect(run()).rejects.toThrow();expect((await db.managementOperation.findUniqueOrThrow({where:{id:op.id}})).state).toBe('PENDING');}
     finally{await db.$executeRawUnsafe('ALTER TABLE "SecurityAudit" DROP CONSTRAINT "'+constraint+'"');}
   }
   if(index===3){await expect(run()).rejects.toThrow();binding=true;}
   const end=index===3?'CONFIRMED_AND_PROJECTED':'STEP_CONFIRMED';
   expect(await run()).toBe(end);await run();
   expect(await db.managementOperation.findUnique({where:{id:op.id}})).toMatchObject({state:end,authorityId:index===3?id(10):id(6)});
   expect(await db.securityAudit.count({where:{objectId:op.id,action:end}})).toBe(1);
  }
  expect((await db.authorityProjection.findUniqueOrThrow({where:{organization:org}})).snapshot).toMatchObject({controller:id(5),authorityId:id(10)});
 }finally{await db.$disconnect();vi.unstubAllEnvs();}
});
