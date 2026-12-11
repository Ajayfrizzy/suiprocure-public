import {expect,it} from 'vitest';
import {Transaction,TransactionDataBuilder} from '@mysten/sui/transactions';
import {evidenceHash,manifestDigest,TESTNET_V2_PACKAGE} from '@suiprocure/contracts';
import {genesis,originalPackage,verifyReference} from '../src/proof.js';
import {verifyEvidence} from '../src/proofEvidence.js';

async function fixture(pkg:string=originalPackage){
 const signer='0x'+'1'.repeat(64),agreement='0x'+'2'.repeat(64);
 const tx=new Transaction();
 tx.setSender(signer);tx.setGasPrice(1);tx.setGasBudget(100);tx.setGasPayment([{objectId:agreement,version:'1',digest:genesis}]);
 tx.moveCall({target:pkg+'::delivery::inspect'});
 const bytes=await tx.build(),transaction=TransactionDataBuilder.getDigestFromBytes(bytes);
 const reference={version:1,network:'sui:testnet',packageId:pkg,transaction,signer,agreement,event:'escrow::FinancialEvent'};
 const fields:Record<string,unknown>={agreement,principal:'100',paid:'15',refunded:'25',locked:'60'};
 const event={contents:{type:{repr:pkg+'::'+reference.event},json:fields}};
 const receipt={genesis:{digest:genesis},transaction:{transactionBcs:Buffer.from(bytes).toString('base64'),
   effects:{status:'SUCCESS',checkpoint:{sequenceNumber:1,digest:genesis},events:{nodes:[event],pageInfo:{hasNextPage:false}}}}};
 return {reference,receipt,event,read:async()=>receipt};
}
it('checks sender, transaction bytes, finalized event and balances without a database',async()=>{
 const f=await fixture();const run=(overrides={})=>verifyReference({...f.reference,...overrides},f.read);
 expect((await run()).checks).toMatchObject({execution:'PASS',package:'PASS',event:'PASS',financialConservation:'PASS',attribution:'PASS',authorization:'UNKNOWN'});
 expect((await run({signer:f.reference.agreement})).checks.attribution).toBe('FAIL');
 expect((await run({packageId:f.reference.signer})).checks.package).toBe('FAIL');
 expect((await run({eventDigest:'sha256:'+'0'.repeat(64)})).checks.event).toBe('FAIL');
 f.event.contents.json.locked='59';expect((await run()).checks.financialConservation).toBe('FAIL');
 expect((await run({transaction:genesis})).checks.checkpoint).toBe('FAIL');
 f.receipt.genesis.digest=f.reference.transaction;expect((await run()).checks.chain).toBe('FAIL');
});
it('binds a V2 inspection reference to the deployed package and its own event',async()=>{
 const f=await fixture(TESTNET_V2_PACKAGE);
 f.reference.event='delivery::DeliveryObserved';
 f.event.contents.type.repr=TESTNET_V2_PACKAGE+'::'+f.reference.event;
 expect((await verifyReference(f.reference,f.read)).checks).toMatchObject({package:'PASS',event:'PASS',authorization:'PASS'});
 expect((await verifyReference({...f.reference,packageId:originalPackage},f.read)).checks.package).toBe('FAIL');
});
it('keeps unavailable and incomplete observations unknown',async()=>{
 const f=await fixture();
 expect((await verifyReference(f.reference,async()=>{throw Error('offline');})).checks.chain).toBe('UNKNOWN');
 f.receipt.transaction.effects.events.nodes=[];f.receipt.transaction.effects.events.pageInfo.hasNextPage=true;
 expect((await verifyReference(f.reference,f.read)).checks.event).toBe('UNKNOWN');
});
it('binds fetched ciphertext and current certification to an emitted manifest digest',async()=>{
 const f=await fixture(),bytes=new Uint8Array([1,2,3]),object=f.reference.agreement,blob='a'.repeat(43);
 const manifest={schema:'suiprocure.evidence.v1',network:'sui:testnet',artifacts:[{walrusBlobObjectId:object,walrusBlobId:blob,ciphertextDigest:await evidenceHash(bytes)}]};
 f.reference.event='evidence::ManifestRecorded';f.event.contents.type.repr=originalPackage+'::'+f.reference.event;
 f.event.contents.json.manifest=[...Buffer.from((await manifestDigest(manifest)).slice(7),'hex')];
 const report=()=>verifyReference(f.reference,f.read);
 const reader={certificate:async()=>({object,blob,size:3,start:1,end:5,certified:2,epoch:3,deletable:false}),bytes:async()=>bytes};
 for(const [input,storage,expected] of [
   [manifest,reader,{manifest:'PASS',certification:'PASS',integrity:'PASS',availability:'PASS'}],
   [{...manifest,category:'changed'},reader,{manifest:'FAIL',availability:'UNKNOWN'}],
   [manifest,{...reader,bytes:async()=>new Uint8Array(3)},{integrity:'FAIL',availability:'UNKNOWN'}],
   [manifest,{...reader,bytes:async()=>{throw Error('offline');}},{certification:'PASS',availability:'UNKNOWN'}]
 ] as const){
   const r=await report();await verifyEvidence(r,input,storage);expect(r.checks).toMatchObject(expected);
 }
});

it('verifies a ratified agreement and rejects a different expected commercial digest',async()=>{
 const {agreementLayout,typedCommitment}=await import('../src/agreement.js');
 const f=await fixture(),a=f.reference.agreement,b=f.reference.signer,award=Buffer.alloc(16,7),hash=Buffer.alloc(32,3);
 const id='0x'+'3'.repeat(64);
 const commitment=typedCommitment(a,id,award,'1200',hash.toString('hex'));
 const agreement={id:a,award:[...award],amount_mist:'1200',commitment:[...Buffer.from(commitment,'hex')],buyer:a,supplier:id,
   digest:[...hash],supplier_signer:id,buyer_signer:b,ratified_ms:'123'};
 f.reference.event='terms::AgreementRatified';f.event.contents.type.repr=originalPackage+'::'+f.reference.event;
 Object.assign(f.event.contents.json,{buyer:a,supplier:id,digest:[...hash]});
 Object.assign(f.receipt.transaction.effects,{objectChanges:{nodes:[{outputState:{address:a,asMoveObject:{contents:{
   type:{repr:originalPackage+'::terms::Agreement'},bcs:agreementLayout.serialize(agreement).toBase64()}}}}]}});
 expect((await verifyReference({...f.reference,termsDigest:hash.toString('hex')},f.read)).checks.bilateralRatification).toBe('PASS');
 expect((await verifyReference({...f.reference,termsDigest:'0'.repeat(64)},f.read)).checks.commercialCommitment).toBe('FAIL');
});

it('signs report bytes reproducibly and detects altered observations',async()=>{
 const {generateKeyPairSync,verify}=await import('node:crypto');
 const {signReport}=await import('../src/proofAudit.js');
 const {canonicalEvidence}=await import('@suiprocure/contracts');
 const {privateKey,publicKey}=generateKeyPairSync('ed25519');
 const payload={status:'UNKNOWN'};
 const signed=signReport(payload,privateKey.export({type:'pkcs8',format:'pem'}).toString());
 if(!('signature' in signed))throw Error();
 const sig=Buffer.from((signed.signature as {value:string}).value,'base64');
 const bytes=(status:string)=>Buffer.from('suiprocure.report.v1\n'+canonicalEvidence({status}));
 expect(verify(null,bytes('UNKNOWN'),publicKey,sig)).toBe(true);
 expect(verify(null,bytes('PASS'),publicKey,sig)).toBe(false);
});

it('attributes a single guarded inspection call only to the finalized transaction sender',async()=>{
 const f=await fixture();f.reference.event='delivery::DeliveryObserved';
 f.event.contents.type.repr=originalPackage+'::'+f.reference.event;
 f.event.contents.json.signer=f.reference.signer;
 expect((await verifyReference(f.reference,f.read)).checks.authorization).toBe('PASS');
 f.event.contents.json.signer=f.reference.agreement;
 expect((await verifyReference(f.reference,f.read)).checks.authorization).toBe('FAIL');
});

it('retries webhook delivery with stable receiver identity and signs only scoped public references',async()=>{
 const {relayProofs}=await import('../src/proofAudit.js');
 const {createHmac}=await import('node:crypto');
 const env={SUIPROCURE_PROOF_WEBHOOK:'https://fixture.invalid/audit',SUIPROCURE_PROOF_WEBHOOK_SECRET:'s'.repeat(32),
   SUIPROCURE_PROOF_WEBHOOK_ORG:'00000000-0000-7000-8000-000000000004'};
 const row={id:env.SUIPROCURE_PROOF_WEBHOOK_ORG,digest:genesis,checkpoint:4n};
 let recorded=false;
 const deliveries:string[]=[];
 let closedResponses=0;
 const db={$queryRaw:async()=>recorded?[]:[row],$executeRaw:async()=>{recorded=true;}};
 const send:typeof fetch=async(_,options)=>{
   const headers=new Headers(options?.headers),body=String(options?.body);
   expect(createHmac('sha256',env.SUIPROCURE_PROOF_WEBHOOK_SECRET).update(headers.get('x-proof-timestamp')+'.'+body).digest('hex')).toBe(headers.get('x-proof-signature'));
   expect(Object.keys(JSON.parse(body)).sort()).toEqual(['checkpoint','event','id','network','transaction','version']);
   deliveries.push(headers.get('x-proof-id')!);
   const responseBody=new ReadableStream({cancel(){closedResponses++;}});
   return new Response(responseBody,{status:deliveries.length===1?503:200});
 };
 const relay=()=>relayProofs(db as never,env,send);
 await expect(relay()).rejects.toThrow();await relay();await relay();
 expect(closedResponses).toBe(2);
 expect(deliveries).toHaveLength(2);expect(new Set(deliveries).size).toBe(1);
});

it('reconciles terminal allocations with both escrow beneficiaries and the protected reserve',async()=>{
 const {caseLayout}=await import('../src/dispute.js');
 const {escrowType}=await import('../src/finance.js');
 const f=await fixture(),agreement=f.reference.agreement,signer=f.reference.signer;
 const id=(n:number)=>'0x'+n.toString(16).padStart(64,'0');
 const held='60',supplier_mist='35',buyer_mist='25',reason=Array(32).fill(1);
 const ballot={agreement,lot:[7],held,panel:[id(3),id(4),id(5)],opens:'1',deadline:'8',appeal_ms:'3',
   voters:[id(3),id(4)],choices:[reason,reason],provisional:reason,appeal_until:'11'};
 const c={id:id(7),agreement,buyer:id(8),supplier:id(9),escrow:id(10),trust:id(11),award:Array(16).fill(1),lot:[7],
   held,alternate:[id(12),id(13),id(14)],round:0,ballot,supplier_mist,buyer_mist,settled:true};
 const vault={id:c.escrow,schedule:{agreement,fulfillment:reason,buyer_recipient:c.buyer,supplier_recipient:c.supplier,line_totals:['100']},
   principal:'100',limits:['100'],settled:['60'],funds:'40',paid:'35',refunded:'25',closed:false};
 const output=(address:string,name:string,bcs:string)=>({outputState:{address,asMoveObject:{contents:{type:{repr:originalPackage+'::'+name},bcs}}}});
 Object.assign(f.receipt.transaction.effects,{objectChanges:{nodes:[output(c.id,'dispute::Case',caseLayout.serialize(c).toBase64()),
   output(vault.id,'escrow::Escrow',escrowType.serialize(vault).toBase64())]}});
 f.reference.event='dispute::CaseEvent';
 f.event.contents.type.repr=originalPackage+'::'+f.reference.event;
 Object.assign(f.event.contents.json,{case_id:c.id,action:5,actor:signer,at:'12'});
 const payment=(action:number,recipient:string,amount:string)=>({contents:{type:{repr:originalPackage+'::escrow::FinancialEvent'},
   json:{action,recipient,amount,escrow:c.escrow,agreement,actor:signer,principal:'100',paid:'35',refunded:'25',locked:'40'}}});
 const supplier=payment(5,c.supplier,supplier_mist);
 f.receipt.transaction.effects.events.nodes.push(supplier,payment(6,c.buyer,buyer_mist));
 expect((await verifyReference(f.reference,f.read)).checks.beneficiaryAllocation).toBe('PASS');
 supplier.contents.json.recipient=c.buyer;
 expect((await verifyReference(f.reference,f.read)).checks.beneficiaryAllocation).toBe('FAIL');
});

it('keeps interrupted and unavailable reads isolated under concurrent verification',async()=>{
 const f=await fixture();
 const reads=await Promise.all(Array.from({length:24},(_,index)=>verifyReference(f.reference,async()=>{
   if(index%3===0)throw Error('synthetic provider interruption');
   if(index%3===1)return {...f.receipt,transaction:null};
   return f.receipt;
 })));
 reads.forEach((r,i)=>{
   expect(r.checks.execution).toBe(i%3===2?'PASS':'UNKNOWN');
   expect(r.checks.chain).toBe(i%3===0?'UNKNOWN':'PASS');
 });
});
