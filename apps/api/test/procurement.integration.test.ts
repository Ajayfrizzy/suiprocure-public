import {verifyReference,genesis as proofGenesis} from '../src/proof.js';
import {declarationProvider} from '../src/declarations.js';
import {panelProvider} from '../src/panelCases.js';
import {caseLayout,voteDigest} from '../src/dispute.js';
import * as arbitrators from '../src/arbitrator.js';
import {testnetGenesis} from '../src/registration.js';
import {spawn,type ChildProcess} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {bcs} from '@mysten/sui/bcs';
import {SuiGraphQLClient} from '@mysten/sui/graphql';
import {Transaction,TransactionDataBuilder} from '@mysten/sui/transactions';
import {reconcileOperation,discoverOperation} from '../src/receipt.js';
import {committeeV1,associatedData,protectedBlob,evidenceHash,decryptProtectedBlob,encryptArtifact,manifestDigest} from '@suiprocure/contracts';
import {blobIdFromInt} from '@mysten/walrus';
import {storageProvider,blobLayout,verifyStorage} from '../src/storage.js';
import {typedCommitment} from '../src/agreement.js';
import {createHash,randomBytes} from 'node:crypto';
import {Ed25519Keypair} from '@mysten/sui/keypairs/ed25519';
import {credentialMessage,qualificationConfig} from '../src/qualificationRegistry.js';
import {PrismaClient} from '@prisma/client';
import {expect,it,vi} from 'vitest';
import {canonical,commercialDigest} from '../src/commercial.js';
import {buildApp} from '../src/app.js';

it.skipIf(process.env.M2_DB_TEST!=='1')('isolates invitations and serializes competing quote revisions',async()=>{
 const url=new URL(process.env.DATABASE_URL!);
 if(url.hostname!=='127.0.0.1'||!/^\/suiprocure_m2_test(?:_[0-9]+)?$/.test(url.pathname))throw Error('Dedicated DB required');
 const db=new PrismaClient();
 const org=(n:number)=>'00000000-0000-7000-8000-'+n.toString().padStart(12,'0');
 const [buyer,supplier,outsider]=[org(1),org(2),org(3)];
 const second=org(4);
 const packageId='0x'+'1'.repeat(64);
 process.env.SUI_TESTNET_PACKAGE_ID=packageId;
 const issuer=new Ed25519Keypair(),governance=new Ed25519Keypair();
 Object.assign(process.env,{QUALIFICATION_MODE:'synthetic-testnet',QUALIFICATION_TESTNET_GOVERNANCE:governance.toSuiAddress(),
   QUALIFICATION_BUYER_POLICIES:JSON.stringify({[buyer]:{category:'produce',limitMist:'9007199254740993'}})});
 const realm=qualificationConfig(process.env)!.realm;
 const addr=(n:number)=>'0x'+n.toString(16).padStart(64,'0');
 const evidenceSigner=new Ed25519Keypair();
 const actor=(organization:string)=>organization===buyer?evidenceSigner.toSuiAddress():addr(organization===supplier?11:organization===second?13:12);
 process.env.SUI_TESTNET_APPROVED_V2_PACKAGE_ID=addr(80);
 const jointSupplier=(organization:string)=>organization===supplier&&process.env.M6_JOINT_TEST==='1';
 const makeApp=()=>buildApp(async organization=>({organization,packageId,network:'sui:testnet',authorityId:actor(organization),
  generation:'1',checkpoint:'2',observedHead:'2',status:'finalized',active:true,controller:'controller',
  members:[{nonce:"0",wallet:actor(organization),scope:actor(organization),role:organization===buyer?'BUYER_APPROVER':'SUPPLIER_APPROVER',
    generation:'1',expiresAt:Date.now()+60000,status:'accepted',permissions:'3'},...[...([outsider,second].includes(organization)?['CARRIER_AGENT']:[]),'RECEIVING_OFFICER','INSPECTOR','BUYER_APPROVER',...(jointSupplier(organization)?['SUPPLIER_APPROVER']:[])].map((role,i)=>({nonce:String(i+1),wallet:actor(organization),scope:addr(21),role,generation:'1',expiresAt:Date.now()+60000,status:'accepted' as const,permissions:role==='BUYER_APPROVER'?'5':'1',remainingMist:'9007199254740993'}))]}));
 let app=makeApp();
 const tokens=new Map<string,string>();
 try{
  for(const wallet of [buyer,supplier,outsider,second,issuer.toSuiAddress(),governance.toSuiAddress()]){
   const token=randomBytes(32).toString('hex');tokens.set(wallet,token);
   await db.walletSession.create({data:{tokenHash:createHash('sha256').update(token).digest('hex'),wallet:wallet.startsWith('0x')?wallet:actor(wallet),
    requestedOrganization:buyer,expiresAt:new Date(Date.now()+60000)}});
  }
  const post=(wallet:string,org:string,path:string,payload:object={})=>app.inject({method:'POST',
   url:'/v1/auth/procurement/'+org+'/'+path,payload,headers:{origin:'http://localhost:3000',cookie:'__Host-suiprocure='+tokens.get(wallet)}});
  const id='00000000-0000-7000-8000-'+randomBytes(6).toString('hex');
  const expiresAt=new Date(Date.now()+60000).toISOString();
  const requestId='00000000-0000-7000-8000-'+randomBytes(6).toString('hex');
  const line={lineId:'L1',specification:'Fictional coffee',unit:'KG',quantity:'200'};
  expect((await post(buyer,buyer,'requests/draft',{id:requestId,lines:[line,{...line,lineId:'L2',quantity:'1'}]})).statusCode).toBe(200);
  for(const step of ['submit','approve'])expect((await post(buyer,buyer,'requests/'+step,{id:requestId})).statusCode).toBe(200);
  expect((await post(buyer,buyer,'rfqs/send',{id,requestId,specification:'Fictional coffee',quantity:'200',unit:'KG',closesAt:expiresAt,suppliers:[supplier,second]})).statusCode).toBe(201);
  expect((await post(outsider,buyer,'buyer/rfqs')).statusCode).toBe(403);
  const quote={previousVersion:0,totalMist:'9007199254740993',expiresAt};
  expect((await post(outsider,outsider,'rfqs/'+id+'/quote',quote)).statusCode).toBe(404);
  const submit=()=>post(supplier,supplier,'rfqs/'+id+'/quote',quote);
  expect((await Promise.all([submit(),submit()])).map(r=>r.statusCode).sort()).toEqual([200,409]);
  const competing=await post(second,second,'rfqs/'+id+'/quote',quote);
  expect(competing.statusCode).toBe(200);
  const rows=(await post(buyer,buyer,'buyer/rfqs')).json();
  expect(rows.find((r:{id:string})=>r.id===id).comparison[0].totalMist).toBe(quote.totalMist);
  const latest=rows.find((r:{id:string})=>r.id===id).comparison[0];
  const invited=(await post(supplier,supplier,'supplier/rfqs')).json().find((r:{id:string})=>r.id===id);
  expect(invited.lines.map((l:{quantity:string})=>l.quantity)).toEqual(['200','1']);
  expect((await post(supplier,buyer,'rfqs/'+id+'/close')).statusCode).toBe(403);
  expect((await post(buyer,buyer,'rfqs/'+id+'/close')).json()).toEqual({state:'CLOSED'});
  expect((await post(supplier,supplier,'rfqs/'+id+'/quote',{...quote,previousVersion:1})).statusCode).toBe(409);
  const policy='sha256:'+'0'.repeat(64);
  const panelPolicy = {trust: addr(101), primary: [102,103,104].map(n=>addr(n)),
    alternate: [105,106,107].map(n=>addr(n)), quorum: 2, exchangeMs: '86400000',
    decisionWindowMs: '604800000', appealWindowMs: '259200000', alternateWindowMs: '1209600000',
    bilateralWindowMs: '1209600000', fallback: 'DISPUTED_BUYER_REFUND'};
  const withPanel = process.env.M6_PANEL_TEST === '1';
  let panelFault='',caseBcs='',disclosureValue:string|null=null;
  const fixtureCase='0x'+randomBytes(32).toString('hex');
  let declarationHead=2;
  let declarationMode:'missing'|'clear'|'conflict'='clear';
  let adjudicationProvider:SuiGraphQLClient|undefined;
  const joint=process.env.M6_JOINT_TEST==='1';
  const appeal=process.env.M6_APPEAL_TEST==='1';
  const adjudicate=process.env.M6_VOTE_TEST==='1';
  if (withPanel) {
    const pkg=addr(80),registry=addr(40),registrar=addr(110),verifier=addr(111);
    Object.assign(process.env,{SUI_TESTNET_ARBITRATOR_TRUST_ID:panelPolicy.trust,SUI_TESTNET_ARBITRATOR_PACKAGE_ID:pkg,
      SUI_TESTNET_REGISTRY_ID:registry,SUI_TESTNET_ARBITRATOR_REGISTRAR:registrar,SUI_TESTNET_ARBITRATOR_VERIFIER:verifier,
      SUIPROCURE_TRUST_DOMAIN:'synthetic-testnet',SUI_TESTNET_GENESIS_DIGEST:testnetGenesis});
    const table=bcs.struct('Table',{id:bcs.Address,size:bcs.u64()});
    const trust=bcs.struct('Trust',{id:bcs.Address,registry:bcs.Address,registrar:bcs.Address,verifier:bcs.Address,expires:bcs.u64(),
      people:table,members:table,declarations:table});
    const expires=String(Date.now()+90*86400000);
    const admission=bcs.struct('Admission',{person:bcs.vector(bcs.u8()),expires:bcs.u64(),status:bcs.u8()});
    const provider=new SuiGraphQLClient({network:'testnet',url:'https://synthetic.invalid',fetch:async(_,init)=>{
      const {variables:v}=JSON.parse(String(init?.body));
      if(!v?.id)return Response.json({data:{genesis:{digest:testnetGenesis},checkpoint:{sequenceNumber:declarationHead,timestamp:new Date().toISOString()}}});
      if(v.id===fixtureCase&&v.name)return Response.json({data:{object:{address:v.id,dynamicField:disclosureValue===null?null:{
        name:{type:{repr:v.name.type},bcs:v.name.bcs},value:{type:{repr:addr(90)+'::dispute::Disclosure'},bcs:disclosureValue}}}}});
      if(v.id===fixtureCase)return Response.json({data:{object:{address:v.id,owner:{__typename:'Shared'},asMoveObject:{contents:{type:{repr:addr(90)+'::dispute::Case'},bcs:caseBcs}}}}});
      if(v.id===panelPolicy.trust)return Response.json({data:{trust:{address:v.id,owner:{__typename:'Shared'},asMoveObject:{contents:{
        type:{repr:pkg+'::arbitrator::Trust'},bcs:trust.serialize({id:v.id,registry,registrar,verifier,expires,
          people:{id:addr(112),size:6},members:{id:addr(113),size:6},declarations:{id:addr(114),size:6}}).toBase64()}}}}});
      const member=v.id===addr(113);
      const wallets=[...panelPolicy.primary,...panelPolicy.alternate];
      const index=member?wallets.indexOf(bcs.Address.fromBase64(v.name.bcs)):-1;
      const person=createHash('sha256').update('fictional-person-'+(panelFault==='duplicate'?0:index)).digest();
      if(!member&&declarationMode==='missing')return Response.json({data:{object:{address:v.id,dynamicField:null}}});
      const value=member?{type:{repr:pkg+'::arbitrator::Admission'},bcs:admission.serialize({person,expires,status:panelFault==='revoked'?2:panelFault==='suspended'?1:0}).toBase64()}
        :{type:{repr:'bool'},bcs:bcs.bool().serialize(panelFault==='conflict'||declarationMode==='conflict').toBase64()};
      return Response.json({data:{object:{address:v.id,dynamicField:{name:{type:{repr:v.name.type},bcs:v.name.bcs},value}}}});
    }});
    adjudicationProvider=provider;
    const verify=arbitrators.verifyAwardPanel;
    vi.spyOn(arbitrators,'verifyAwardPanel').mockImplementation((trust,wallets,award,b,s)=>verify(trust,wallets,award,b,s,provider));
  }
  const terms=canonical({currency:'SUI',currencyPrecision:9,partialShipmentsAllowed:true,totalMist:quote.totalMist,
    taxMist:'0',feesMist:'0',inspectionWindowMs:'259200000',challengeWindowMs:'5000',deliveryStartMs:'1',deliveryEndMs:String(Date.now()+86400000),
    deliveryLocationCommitment:policy,inspectionPolicyDigest:policy,acceptancePolicyDigest:policy,settlementPolicyDigest:policy,
    ...(withPanel ? {resolutionPolicy: panelPolicy,
      resolutionPolicyDigest: 'sha256:'+createHash('sha256').update(canonical(panelPolicy)).digest('hex')} : {resolutionPolicyDigest:policy}),
    evidencePolicyDigest:committeeV1.policyDigest,cancellationPolicyDigest:policy,
    lines:[['L1','150',quote.totalMist],['L2','1','0']].map(([lineId,quantity,lineTotalMist])=>({
      lineId,quantity,lineTotalMist,unitCode:'KG',specificationCommitment:'sha256:'+createHash('sha256').update(line.specification).digest('hex')}))});
  const select=(digest:string)=>post(buyer,buyer,'rfqs/'+id+'/select',{supplier,version:1,digest,terms});
  expect((await select('0'.repeat(64))).statusCode).toBe(409);
  expect((await select(latest.digest)).statusCode).toBe(409);
  const qualification=(wallet:string,path:string,payload:object)=>app.inject({method:'POST',url:'/v1/auth/qualifications/'+path,
    payload,headers:{origin:'http://localhost:3000',cookie:'__Host-suiprocure='+tokens.get(wallet)}});
  expect((await qualification(governance.toSuiAddress(),'issuers',{issuer:issuer.toSuiAddress(),category:'produce',state:'ACTIVE'})).statusCode).toBe(200);
  const fields={id:org(8),buyer,supplier,category:'produce',profile:'Fictional coffee grower',evidenceDigest:'1'.repeat(64),expiresAt};
  const {signature}=await issuer.signPersonalMessage(new TextEncoder().encode(credentialMessage({...fields,realm,issuer:issuer.toSuiAddress(),expiresAt:new Date(expiresAt)})));
  expect((await qualification(issuer.toSuiAddress(),'issue',{...fields,signature})).statusCode).toBe(200);
  const selected=await select(latest.digest);
  expect(selected.statusCode).toBe(200);
  expect(commercialDigest(selected.json().canonicalTerms)).toBe(selected.json().manifestDigest);
  expect(JSON.parse(selected.json().canonicalTerms).selectedQuote).toMatchObject({version:1,digest:latest.digest});
  expect((await post(supplier,supplier,'rfqs/'+id+'/quote',{...quote,previousVersion:1})).statusCode).toBe(409);
  const replace=()=>post(buyer,buyer,'rfqs/'+id+'/reselect',{supplier,version:1,digest:latest.digest,
   terms,previousManifestDigest:selected.json().manifestDigest});
  expect((await Promise.all([replace(),replace()])).map(r=>r.statusCode).sort()).toEqual([200,409]);
  const alternate={...fields,id:org(9),supplier:second};
  const signed=await issuer.signPersonalMessage(new TextEncoder().encode(credentialMessage({...alternate,realm,issuer:issuer.toSuiAddress(),expiresAt:new Date(expiresAt)})));
  expect((await qualification(issuer.toSuiAddress(),'issue',{...alternate,signature:signed.signature})).statusCode).toBe(200);
  const remaining=JSON.parse(terms);
  remaining.lines=remaining.lines.slice(0,1);
  const allocate=(quantity:string)=>post(buyer,buyer,'rfqs/'+id+'/select',{supplier:second,version:1,digest:competing.json().digest,
    terms:canonical({...remaining,lines:[{...remaining.lines[0],quantity}]})});
  expect((await allocate('51')).statusCode).toBe(409);
  const split=await allocate('50');
  expect(split.statusCode).toBe(200);
  expect(split.json().awardId).not.toBe(selected.json().awardId);
  expect((await allocate('50')).statusCode).toBe(409);
  const preparedSplit=await post(second,second,'supplier/rfqs/'+id+'/prepare',{digest:split.json().manifestDigest});
  expect(preparedSplit.statusCode).toBe(200);
  const race=await Promise.all([
    app.inject({method:'POST',url:'/v1/auth/operations/'+preparedSplit.json().operationId,payload:{release:true},
      headers:{origin:'http://localhost:3000',cookie:'__Host-suiprocure='+tokens.get(second)}}),
    post(buyer,buyer,'rfqs/'+id+'/reselect',{supplier:second,version:1,digest:competing.json().digest,
      terms:canonical({...remaining,lines:[{...remaining.lines[0],quantity:'50'}]}),previousManifestDigest:split.json().manifestDigest})
  ]);
  expect(race.map(r=>r.statusCode).sort()).toEqual([200,409]);
  const survivingSplit=await db.commercialSelection.findUniqueOrThrow({where:{awardId:split.json().awardId}});
  expect(survivingSplit.ratificationStarted).toBe(race[0].statusCode===200);
  const archived=await db.supersededSelection.findUniqueOrThrow({where:{manifestDigest:selected.json().manifestDigest}});
  expect(Buffer.from(archived.canonicalBytes).toString()).toBe(selected.json().canonicalTerms);
  const current=await db.commercialSelection.findFirstOrThrow({where:{rfqId:id,supplier}});
  expect(archived.replacementDigest).toBe(current.manifestDigest);
  if(withPanel){
    const wallets=[...panelPolicy.primary,...panelPolicy.alternate];
    const body={award:current.awardId,wallets,exchangeMs:panelPolicy.exchangeMs};
    const candidate=await post(buyer,buyer,'rfqs/'+id+'/panel',body);
    expect(candidate.statusCode,candidate.body).toBe(200);
    expect(JSON.parse(candidate.json().terms).resolutionPolicy).toEqual(panelPolicy);
    for(const denial of ['duplicate','suspended','conflict']){
      panelFault=denial;
      expect((await post(buyer,buyer,'rfqs/'+id+'/panel',body)).statusCode).toBe(409);
    }
    panelFault='';
    expect((await post(supplier,buyer,'rfqs/'+id+'/panel',body)).statusCode).toBe(403);
  }
  for(const side of ['supplier','buyer'] as const){
    const who=side==='buyer'?buyer:supplier;
    const prep=await post(who,who,side+'/rfqs/'+id+'/prepare',{digest:current.manifestDigest});
    expect(prep.statusCode,prep.body).toBe(200);
    const key=prep.json().operationId;
    const operation=(payload:object)=>app.inject({method:'POST',url:'/v1/auth/operations/'+key,payload,
      headers:{origin:'http://localhost:3000',cookie:'__Host-suiprocure='+tokens.get(who)}});
    if(withPanel){
      for(const denial of ['conflict','suspended','duplicate']){
        panelFault=denial;
        expect((await operation({release:true})).statusCode).toBe(409);
        expect((await db.managementOperation.findUniqueOrThrow({where:{id:key}})).state).toBe('UNSIGNED');
      }
      panelFault='';
    }
    const release=await operation({release:true});expect(release.statusCode,release.body).toBe(200);
    expect((await operation({release:true})).statusCode).toBe(409);
    expect((await post(buyer,buyer,'rfqs/'+id+'/reselect',{supplier,version:1,digest:latest.digest,terms,
      previousManifestDigest:current.manifestDigest})).statusCode).toBe(409);
    const data=Transaction.from(release.json().transaction).getData();
    if (withPanel) expect(data.commands[0]?.MoveCall?.function).toBe(side==='buyer'?'ratify_with_panel':'propose_with_panel');
    for(const [i,input] of data.inputs.entries())if(input.UnresolvedObject)data.inputs[i]={$kind:'Object',Object:{
      $kind:'SharedObject',SharedObject:{objectId:input.UnresolvedObject.objectId,initialSharedVersion:'1',mutable:true}}};
    const built=Transaction.from(JSON.stringify(data));built.setGasBudget(1000);built.setGasPrice(1);
    built.setGasPayment([{objectId:addr(99),version:'1',digest:'1'.repeat(32)}]);
    const bytes=await built.build(),digest=TransactionDataBuilder.getDigestFromBytes(bytes);
    const objectId=addr(side==='supplier'?20:21);
    expect(current.awardId).not.toBe(id);
    expect(current.awardId).toBe(selected.json().awardId);
    const award=Buffer.from(current.awardId.replaceAll('-',''),'hex');
    const fields={id:bcs.Address,award:bcs.vector(bcs.u8()),amount_mist:bcs.u64(),commitment:bcs.vector(bcs.u8()),
      buyer:bcs.Address,supplier:bcs.Address,digest:bcs.vector(bcs.u8())};
    const base={id:objectId,award,amount_mist:quote.totalMist,commitment:Buffer.from(typedCommitment(actor(buyer),actor(supplier),award,quote.totalMist,current.manifestDigest),'hex'),
      buyer:actor(buyer),supplier:actor(supplier),digest:Buffer.from(current.manifestDigest,'hex'),supplier_signer:actor(supplier)};
    const out=side==='buyer'?bcs.struct('Agreement',{...fields,supplier_signer:bcs.Address,buyer_signer:bcs.Address,ratified_ms:bcs.u64()})
      .serialize({...base,buyer_signer:actor(buyer),ratified_ms:'100'}):bcs.struct('Proposal',{...fields,expires_ms:bcs.u64(),supplier_signer:bcs.Address,supplier_grant:bcs.u64()})
      .serialize({...base,expires_ms:Date.parse(expiresAt),supplier_grant:'0'});
    let valid=false;
    const provider=new SuiGraphQLClient({network:'testnet',url:'https://synthetic.invalid',fetch:async(_,init)=>{
      const {variables:v}=JSON.parse(String(init?.body));
      const genesis={digest:'synthetic-genesis'};
      if(v?.filter)return Response.json({data:{genesis,transactions:{nodes:[{digest,transactionBcs:Buffer.from(bytes).toString('base64')}],pageInfo:{hasNextPage:false}}}});
      if(!v?.digest)return Response.json({data:{genesis,checkpoint:{sequenceNumber:12}}});
      return Response.json({data:{genesis,transaction:{transactionBcs:Buffer.from(bytes).toString('base64'),effects:{
        status:'SUCCESS',checkpoint:{sequenceNumber:12},objectChanges:{nodes:[{outputState:{address:valid?objectId:addr(44),version:1,asMoveObject:{
          contents:{type:{repr:addr(80)+'::terms::'+(side==='buyer'?'Agreement':'Proposal')},bcs:out.toBase64()}}}}]}}}}});
    }});
    await app.close();app=makeApp();
    const stored=()=>db.managementOperation.findUniqueOrThrow({where:{id:key}});
    await discoverOperation(db,await stored(),'synthetic-genesis',provider);
    expect((await stored()).digest).toBe(digest);
    const reconcile=async()=>reconcileOperation(db,await stored(),async()=>null,'synthetic-genesis',provider);
    expect(await reconcile()).toBe('PENDING');valid=true;
    if(side==='buyer'){
      const constraint='audit_'+key.replaceAll('-','');
      await db.$executeRawUnsafe('ALTER TABLE "SecurityAudit" ADD CONSTRAINT "'+constraint+'" CHECK ("objectId" <> '+ "'"+key+"') NOT VALID");
      try{await expect(reconcile()).rejects.toThrow();expect((await stored()).state).toBe('PENDING');}
      finally{await db.$executeRawUnsafe('ALTER TABLE "SecurityAudit" DROP CONSTRAINT "'+constraint+'"');}
      const fixture=join(await mkdtemp(join(tmpdir(),'suiprocure-award-')),'provider.json');
      const genesis='69WiPg3DAQiwdxfncX6wYQ2siKwAe6L9BZthQea3JNMD';
      await writeFile(fixture,JSON.stringify({available:true,genesis,transaction:{digest,transactionBcs:Buffer.from(bytes).toString('base64')},
        agreementOutput:{address:objectId,version:1,asMoveObject:{contents:{type:{repr:addr(80)+'::terms::Agreement'},bcs:out.toBase64()}}}}));
      let child:ChildProcess|undefined;
      const start=()=>{child=spawn(process.execPath,['--import','./test/fixtures/restart-provider.mjs','dist/main.js'],{stdio:'ignore',
        env:{...process.env,API_HOST:'127.0.0.1',API_PORT:'43827',M1_PROVIDER_FIXTURE:fixture,SUI_TESTNET_REGISTRY_ID:addr(40),SUI_TESTNET_GENESIS_DIGEST:genesis}});};
      const stop=async()=>{if(child&&child.exitCode===null&&child.signalCode===null){const done=once(child,'exit');child.kill('SIGKILL');await done;}};
      try{
        await db.$transaction(async gate=>{
          await gate.$executeRawUnsafe('LOCK TABLE "SecurityAudit" IN SHARE MODE');start();
          let blocked=false;
          for(let i=0;i<120&&!blocked;i++){
            blocked=(await gate.$queryRaw<{blocked:boolean}[]>`SELECT EXISTS(SELECT 1 FROM pg_locks WHERE relation='"SecurityAudit"'::regclass AND NOT granted) AS blocked`)[0]!.blocked;
            if(!blocked)await new Promise(r=>setTimeout(r,100));
          }
          expect(blocked).toBe(true);await stop();
        },{timeout:18000});
        expect((await stored()).state).toBe('PENDING');start();
        for(let i=0;i<120&&(await stored()).state==='PENDING';i++)await new Promise(r=>setTimeout(r,100));
        expect((await stored()).state).toBe('CONFIRMED_AND_PROJECTED');
        expect(await db.securityAudit.count({where:{objectId:key,action:'CONFIRMED_AND_PROJECTED'}})).toBe(1);
      }finally{await stop();}
    }
    expect(await reconcile()).toBe(side==='buyer'?'CONFIRMED_AND_PROJECTED':'STEP_CONFIRMED');
    expect((await stored()).authorityId).toBe(objectId);
  }
  process.env.SUI_TESTNET_EVIDENCE_PACKAGE_ID=addr(90);
  const evidencePath='buyer/awards/'+current.awardId+'/evidence/';
  const draft={id:org(77).slice(0,-12)+randomBytes(6).toString('hex'),category:'COMMERCIAL_DOCUMENT'};
  vi.stubEnv('SUI_TESTNET_SEAL_PROFILE',committeeV1.version);
  vi.stubEnv('SUI_TESTNET_SEAL_SERVER_IDS',committeeV1.objectId);
  const [firstDocument,retryDocument]=await Promise.all([1,2].map(()=>post(buyer,buyer,evidencePath+'prepare-document',draft)));
  expect(firstDocument!.statusCode).toBe(200);
  expect(retryDocument!.json().operationId).toBe(firstDocument!.json().operationId);
  const uploads=(await post(buyer,buyer,evidencePath+'uploads')).json();
  expect(uploads).toHaveLength(1);
  expect(uploads[0]).toMatchObject({id:draft.id,policyObject:null,state:'UNSIGNED'});
  expect((await post(second,second,'supplier/awards/'+current.awardId+'/evidence/uploads')).statusCode).toBe(404);
  // External Sui, storage-node and Seal responses are synthetic; persistence, wallet release,
  // receipt matching, encryption, signature verification and document endpoints are the application code.
  const genesis='synthetic-genesis';
  type Output={address:string;version:number;asMoveObject:{contents:{type:{repr:string};bcs:string}}};
  async function checkpoint(key:string,output:Output,wrong?:Output,signingOrg=buyer,expected='STEP_CONFIRMED',event?:object,extra:Output[]=[]){
    const release=await app.inject({method:'POST',url:'/v1/auth/operations/'+key,payload:{release:true},
      headers:{origin:'http://localhost:3000',cookie:'__Host-suiprocure='+tokens.get(signingOrg)}});
    expect(release.statusCode).toBe(200);
    const data=Transaction.from(release.json().transaction).getData();
    for(const [i,input] of data.inputs.entries())if(input.UnresolvedObject)data.inputs[i]={$kind:'Object',Object:{
      $kind:'SharedObject',SharedObject:{objectId:input.UnresolvedObject.objectId,initialSharedVersion:'1',mutable:true}}};
    const built=Transaction.from(JSON.stringify(data));built.setGasBudget(1000);built.setGasPrice(1);
    built.setGasPayment([{objectId:addr(99),version:'1',digest:'1'.repeat(32)}]);
    const bytes=await built.build(),digest=TransactionDataBuilder.getDigestFromBytes(bytes);
    const transactionBcs=Buffer.from(bytes).toString('base64');
    let observed=wrong??output;
    const provider=new SuiGraphQLClient({network:'testnet',url:'https://synthetic.invalid',fetch:async(_,init)=>{
      const {variables:v}=JSON.parse(String(init?.body));
      if(JSON.parse(String(init?.body)).query.includes('trust:object')&&!v?.digest||v?.name||
        JSON.parse(String(init?.body)).query.includes('sequenceNumber timestamp')){
        const params=JSON.parse(String(init?.body));
        return Response.json(await adjudicationProvider!.query(params));
      }
      const payload=v?.filter?{transactions:{nodes:[{digest,transactionBcs}],pageInfo:{hasNextPage:false}}}:
        v?.digest?{transaction:{transactionBcs,effects:{status:'SUCCESS',events:{nodes:Array.isArray(event)?event:event?[event]:[]},checkpoint:{sequenceNumber:12},objectChanges:{nodes:[{outputState:observed},...extra.map(outputState=>({outputState}))]}}}}:{checkpoint:{sequenceNumber:12}};
      return Response.json({data:{genesis:{digest:genesis},...payload}});
    }});
    await app.close();app=makeApp();
    const stored=()=>db.managementOperation.findUniqueOrThrow({where:{id:key}});
    await discoverOperation(db,await stored(),genesis,provider);
    if(expected==='PENDING')declarationHead=12;
    if(wrong){expect(await reconcileOperation(db,await stored(),async()=>null,genesis,provider)).toBe('PENDING');observed=output;}
    expect(await reconcileOperation(db,await stored(),async()=>null,genesis,provider)).toBe(expected);
    if((await stored()).action==='amendment_activate'){
      const operation=await stored(),row=await db.amendmentOperation.findUniqueOrThrow({where:{id:key}});
      const ref={version:1,network:'sui:testnet',packageId:addr(94),agreement:addr(21),signer:operation.wallet,event:'escrow::AmendmentObserved',
        checkpoint:'12',transaction:digest,termsDigest:row.commitment};
      const independent=async()=>({genesis:{digest:proofGenesis},transaction:{transactionBcs,effects:{status:'SUCCESS',
        checkpoint:{sequenceNumber:12,digest},events:{nodes:[event as {contents:{type:{repr:string};json:Record<string,unknown>}}],pageInfo:{hasNextPage:false}},
        objectChanges:{nodes:[{outputState:output}]}}}});
      const report=await verifyReference(ref,independent);
      expect(report.checks.bilateralRatification).toBe('PASS');
      expect(report.checks.financialConservation).toBe('PASS');
      expect((await verifyReference({...ref,termsDigest:'00'.repeat(32)},independent)).checks.commercialCommitment).toBe('FAIL');
    }
    if(expected==='PENDING'&&(await stored()).action==='panel_declaration'){
      declarationMode='clear';expect(await reconcileOperation(db,await stored(),async()=>null,genesis,provider)).toBe('STEP_CONFIRMED');
    }
  }
  const object=(address:string,type:string,bytes:string):Output=>({address,version:1,asMoveObject:{contents:{type:{repr:type},bcs:bytes}}});
  const policyObject='0x'+randomBytes(32).toString('hex');
  const docLayout=bcs.struct('Document',{id:bcs.Address,agreement:bcs.Address,owner:bcs.Address,owner_role:bcs.u8(),version:bcs.u64(),
    manifest:bcs.vector(bcs.u8()),context_digest:bcs.vector(bcs.u8()),access:bcs.struct('Table',{id:bcs.Address,size:bcs.u64()})});
  const docBytes=docLayout.serialize({
    id:policyObject,agreement:addr(21),owner:actor(buyer),owner_role:2,version:0,manifest:[],context_digest:[],access:{id:addr(41),size:0}}).toBase64();
  await checkpoint(firstDocument!.json().operationId,object(policyObject,addr(90)+'::evidence::Document',docBytes));
  const context={packageId:addr(90),agreementId:current.awardId,agreementVersion:1,eventId:org(78).slice(0,-12)+randomBytes(6).toString('hex'),artifactId:'A1',policyDigest:committeeV1.policyDigest};
  const plaintext=new TextEncoder().encode('fictional supplier invoice');
  const kek=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const artifact=await encryptArtifact(plaintext,context,async key=>new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv},kek,new Uint8Array(key))));
  const blobId=blobIdFromInt('7'),blobObject='0x'+randomBytes(32).toString('hex'),blobType=addr(43)+'::blob::Blob';
  const syntheticTx=async(name:string)=>{const tx=new Transaction();tx.setSender(actor(buyer));tx.moveCall({target:addr(43)+'::fixture::'+name,arguments:[tx.pure.string(randomBytes(8).toString('hex'))]});return tx.toJSON();};
  vi.spyOn(storageProvider,'purchase').mockImplementation(()=>syntheticTx('register'));
  vi.spyOn(storageProvider,'certify').mockImplementation(()=>syntheticTx('certify'));
  vi.spyOn(storageProvider,'network').mockResolvedValue({type:blobType,epoch:2});
  const portable=protectedBlob(artifact);
  const blobDigest=await evidenceHash(portable);
  const purchase={id:draft.id,blobId,rootHash:Buffer.alloc(32,1).toString('base64'),size:portable.length,epochs:14,ciphertextDigest:artifact.ciphertextDigest};
  const buy=async()=>(await post(buyer,buyer,evidencePath+'purchase',purchase)).json();
  const purchaseId=(await buy()).operationId;
  const receipt=(certified_epoch:number|null,end_epoch=16)=>object(blobObject,blobType,blobLayout.serialize({id:blobObject,registered_epoch:2,blob_id:'7',
    size:purchase.size,encoding_type:1,certified_epoch,storage:{id:addr(44),start_epoch:2,end_epoch,storage_size:100},deletable:false}).toBase64());
  await checkpoint(purchaseId,receipt(null));
  expect((await buy()).operationId).toBe(purchaseId);
  expect(storageProvider.purchase).toHaveBeenCalledTimes(1);
  const syntheticStorage=new Map([[blobId,portable.slice()]]);
  const certify=(await post(buyer,buyer,evidencePath+'certify',{id:draft.id,certificate:'synthetic-storage-node-certificate'})).json();
  await checkpoint(certify.operationId,receipt(2),receipt(null));
  const store=await db.evidenceStorage.findUniqueOrThrow({where:{uploadId:draft.id}});
  expect(store.certifiedAt).toBe(12n);
  vi.mocked(storageProvider.network).mockResolvedValueOnce({type:blobType,epoch:16});
  expect(await verifyStorage(store,true,[receipt(2)])).toBeUndefined();
  vi.spyOn(storageProvider,'renew').mockRejectedValueOnce(Error('Interrupted storage provider')).mockImplementation(()=>syntheticTx('extend'));
  const renew=async()=>(await post(buyer,buyer,evidencePath+'renew',{id:draft.id,endEpoch:30})).json();
  expect((await renew()).statusCode).toBe(500);
  expect((await db.evidenceStorage.findUniqueOrThrow({where:{uploadId:draft.id}})).endEpoch).toBe(store.endEpoch);
  const renewal=await renew();
  expect((await renew()).operationId).toBe(renewal.operationId);
  await checkpoint(renewal.operationId,receipt(2,30),receipt(2));
  expect((await db.evidenceStorage.findUniqueOrThrow({where:{uploadId:draft.id}})).endEpoch).toBe(30);
  expect(storageProvider.renew).toHaveBeenCalledTimes(2);
  const manifest={schema:'suiprocure.evidence.v1',network:'sui:testnet',agreementId:current.awardId,agreementVersion:1,eventId:context.eventId,packageId:context.packageId,
    previousManifestDigest:null,category:draft.category,policy:context.policyDigest,protectedBlobDigest:blobDigest,
    artifacts:[{artifactId:'A1',walrusBlobId:blobId,walrusBlobObjectId:store.objectId,certCheckpoint:store.certifiedAt!.toString(),expiryEpoch:31,
    plaintextDigest:artifact.plaintextDigest,ciphertextDigest:artifact.ciphertextDigest}]};
  const attestation={...draft,id:context.eventId,documentId:draft.id,version:1,previousDigest:null,
    manifestDigest:await manifestDigest(manifest),expiresAt:new Date(Date.now()+60000).toISOString()};
  const unprepared={...attestation,documentId:org(77).slice(0,-12)+randomBytes(6).toString('hex')};
  const unpreparedMessage=(await post(buyer,buyer,evidencePath+'attest',unprepared)).json().statement;
  const unpreparedProof=await evidenceSigner.signPersonalMessage(new TextEncoder().encode(unpreparedMessage));
  expect((await post(buyer,buyer,evidencePath+'attest',{...unprepared,signature:unpreparedProof.signature})).statusCode).toBe(409);
  const statement=(await post(buyer,buyer,evidencePath+'attest',attestation)).json().statement;
  const proof=await evidenceSigner.signPersonalMessage(new TextEncoder().encode(statement));
  expect((await post(buyer,buyer,evidencePath+'attest',{...attestation,signature:proof.signature})).statusCode).toBe(200);
  expect((await post(buyer,buyer,evidencePath+'history')).json()[0].manifestDigest).toBe(await manifestDigest(manifest));
  const recordVersion=async()=>(await post(buyer,buyer,evidencePath+'record-version',{versionId:attestation.id})).json();
  const record=await recordVersion();
  expect(record.state).toBe('UNSIGNED');
  expect((await recordVersion()).operationId).toBe(record.operationId);
  const document=docLayout.fromBase64(docBytes);
  const recorded=docLayout.serialize({...document,version:1,manifest:Buffer.from(attestation.manifestDigest.slice(7),'hex'),
    context_digest:await associatedData(context)}).toBase64();
  await checkpoint(record.operationId,object(policyObject,addr(90)+'::evidence::Document',recorded),
    object(policyObject,addr(90)+'::evidence::Document',docBytes));
  const publishManifest=()=>post(buyer,buyer,evidencePath+'retrieval-manifest',{versionId:attestation.id,manifest});
  expect((await publishManifest()).statusCode).toBe(409);
  const extension=(await post(buyer,buyer,evidencePath+'renew',{id:draft.id,endEpoch:31})).json();
  await checkpoint(extension.operationId,receipt(2,31));
  expect((await post(buyer,buyer,evidencePath+'retrieval-manifest',{versionId:attestation.id,manifest})).statusCode).toBe(200);
  const recipientPath=evidencePath.replace('buyer/','supplier/');
  const share={versionId:attestation.id,organization:supplier,wallet:actor(supplier),expiresAt:new Date(Date.now()+30000).toISOString(),revoke:false};
  const access=(await post(buyer,buyer,evidencePath+'permission',share)).json();
  expect(access.state).toBe('UNSIGNED');
  expect((await post(supplier,supplier,recipientPath+'shared')).json()).toEqual([]);
  await checkpoint(access.operationId,object(policyObject,addr(90)+'::evidence::Document',recorded),object(policyObject,addr(90)+'::evidence::Document',docBytes));
  expect((await post(supplier,supplier,recipientPath+'shared')).json()[0].manifest).toEqual(manifest);
  const openShared=()=>post(supplier,supplier,recipientPath+'open-shared',{versionId:attestation.id});
  expect((await openShared()).statusCode).toBe(200);
  expect(await db.securityAudit.count({where:{objectId:attestation.id,action:'evidence.open_requested'}})).toBe(1);
  const revoke=(await post(buyer,buyer,evidencePath+'permission',{...share,revoke:true})).json();
  await checkpoint(revoke.operationId,object(policyObject,addr(90)+'::evidence::Document',recorded));
  expect((await post(supplier,supplier,recipientPath+'shared')).json()).toEqual([]);
  expect((await openShared()).statusCode).toBe(403);
  const replacementRequest={versionId:attestation.id,id:org(77).slice(0,-12)+randomBytes(6).toString('hex')};
  const replacements=await Promise.all([1,2].map(()=>post(buyer,buyer,evidencePath+'replace',replacementRequest)));
  expect(replacements.map(r=>r.json())).toEqual(Array(2).fill({id:replacementRequest.id,revision:2}));
  const replacement=(await post(buyer,buyer,evidencePath+'uploads')).json().find((r:{id:string})=>r.id===replacementRequest.id);
  expect(replacement.policyObject).toBe(policyObject);
  expect(replacement.previousDigest).toBe(attestation.manifestDigest);
  const recipientRead=async(versionId:string,wrapIv:Uint8Array<ArrayBuffer>)=>{
    const library=(await post(supplier,supplier,recipientPath+'shared')).json();
    const entry=library.find((r:{id:string})=>r.id===versionId);
    expect(entry).toBeDefined();
    expect((await post(supplier,supplier,recipientPath+'open-shared',{versionId})).statusCode).toBe(200);
    const m=entry.manifest,a=m.artifacts[0];
    return decryptProtectedBlob(syntheticStorage.get(a.walrusBlobId)!,{packageId:m.packageId,agreementId:m.agreementId,
      agreementVersion:m.agreementVersion,eventId:m.eventId,artifactId:a.artifactId,policyDigest:m.policy},
      {...a,protectedBlobDigest:m.protectedBlobDigest},async envelope=>new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:wrapIv},kek,new Uint8Array(envelope))));
  };
  const regrant=(await post(buyer,buyer,evidencePath+'permission',{...share,expiresAt:new Date(Date.now()+60000).toISOString()})).json();
  await checkpoint(regrant.operationId,object(policyObject,addr(90)+'::evidence::Document',recorded));
  expect(await recipientRead(attestation.id,iv)).toEqual(plaintext);
  const revisedContext={...context,eventId:org(78).slice(0,-12)+randomBytes(6).toString('hex')};
  const revisedText=new TextEncoder().encode('corrected fictional invoice');
  const replacementIv=crypto.getRandomValues(new Uint8Array(12));
  const revised=await encryptArtifact(revisedText,revisedContext,async key=>new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv:replacementIv},kek,new Uint8Array(key))));
  const revisedBytes=protectedBlob(revised),revisedBlob=blobIdFromInt('8'),revisedObject='0x'+randomBytes(32).toString('hex');
  const revisedReceipt=(cert:number|null)=>object(revisedObject,blobType,blobLayout.serialize({id:revisedObject,registered_epoch:2,blob_id:'8',
    size:revisedBytes.length,encoding_type:1,certified_epoch:cert,storage:{id:addr(45),start_epoch:2,end_epoch:16,storage_size:100},deletable:false}).toBase64());
  const purchase2=(await post(buyer,buyer,evidencePath+'purchase',{...purchase,id:replacement.id,blobId:revisedBlob,
    size:revisedBytes.length,ciphertextDigest:revised.ciphertextDigest})).json();
  await checkpoint(purchase2.operationId,revisedReceipt(null));
  syntheticStorage.set(revisedBlob,revisedBytes.slice());
  const cert2=(await post(buyer,buyer,evidencePath+'certify',{id:replacement.id,certificate:'synthetic-certificate-v2'})).json();
  await checkpoint(cert2.operationId,revisedReceipt(2),receipt(2));
  const m2={...manifest,eventId:revisedContext.eventId,previousManifestDigest:attestation.manifestDigest,protectedBlobDigest:await evidenceHash(revisedBytes),
    artifacts:[{...manifest.artifacts[0]!,walrusBlobId:revisedBlob,walrusBlobObjectId:revisedObject,expiryEpoch:16,plaintextDigest:revised.plaintextDigest,ciphertextDigest:revised.ciphertextDigest}]};
  const v2={...attestation,id:m2.eventId,version:2,previousDigest:attestation.manifestDigest,manifestDigest:await manifestDigest(m2)};
  const msg2=(await post(buyer,buyer,evidencePath+'attest',v2)).json().statement;
  const sig2=await evidenceSigner.signPersonalMessage(new TextEncoder().encode(msg2));
  expect((await post(buyer,buyer,evidencePath+'attest',{...v2,signature:sig2.signature})).statusCode).toBe(200);
  const reg2=(await post(buyer,buyer,evidencePath+'record-version',{versionId:v2.id})).json();
  const state2=object(policyObject,addr(90)+'::evidence::Document',docLayout.serialize({...document,version:2,
    manifest:Buffer.from(v2.manifestDigest.slice(7),'hex'),context_digest:await associatedData(revisedContext)}).toBase64());
  await checkpoint(reg2.operationId,state2);
  expect((await openShared()).statusCode).toBe(409);
  expect((await post(buyer,buyer,evidencePath+'retrieval-manifest',{versionId:v2.id,manifest:m2})).statusCode).toBe(200);
  const grant2=(await post(buyer,buyer,evidencePath+'permission',{...share,versionId:v2.id})).json();
  await checkpoint(grant2.operationId,state2);
  expect(await recipientRead(v2.id,replacementIv)).toEqual(revisedText);
  const retrieve=async(recipient:string,bytes:Uint8Array)=>decryptProtectedBlob(bytes,context,{...artifact,protectedBlobDigest:blobDigest},async envelope=>{
    if(recipient!==actor(buyer))throw Error('Synthetic Seal policy denied access');
    return new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv},kek,new Uint8Array(envelope)));
  });
  expect(await retrieve(actor(buyer),syntheticStorage.get(blobId)!)).toEqual(plaintext);
  await expect(retrieve(actor(second),artifact.ciphertext)).rejects.toThrow();
  await expect(retrieve(actor(buyer),new Uint8Array(purchase.size))).rejects.toThrow();
  vi.restoreAllMocks();
  const cancelId='00000000-0000-7000-8000-'+randomBytes(6).toString('hex');
  expect((await post(buyer,buyer,'rfqs/send',{id:cancelId,specification:'Cancelled RFQ',quantity:'1',unit:'EA',closesAt:expiresAt,suppliers:[supplier]})).statusCode).toBe(201);
  expect((await post(buyer,buyer,'rfqs/'+cancelId+'/cancel')).json()).toEqual({state:'CANCELLED'});
  expect((await post(supplier,supplier,'rfqs/'+cancelId+'/quote',quote)).statusCode).toBe(409);
  const timeline=(await post(buyer,buyer,'buyer/rfqs/'+id+'/agreement-review',{awardId:current.awardId})).json().timeline;
  const finalStep=timeline.find((r:{action:string})=>r.action==='agreement_ratify');
  const exportProof=(wallet:string)=>app.inject({method:'GET',url:'/v1/auth/procurement/'+buyer+'/buyer/proofs/'+finalStep.id,
    headers:{origin:'http://localhost:3000',cookie:'__Host-suiprocure='+tokens.get(wallet)}});
  expect((await exportProof(buyer)).json()).toMatchObject({transaction:finalStep.digest,termsDigest:current.manifestDigest,version:1});
  expect((await exportProof(supplier)).statusCode).toBe(403);
  expect(timeline.map((row:{state:string})=>row.state)).toEqual(['STEP_CONFIRMED','CONFIRMED_AND_PROJECTED']);
  process.env.SUI_TESTNET_FULFILLMENT_PACKAGE_ID=addr(91);
  const proposal=(await post(supplier,supplier,'supplier/rfqs/'+id+'/prepare-fulfillment',{digest:current.manifestDigest})).json();
  expect(proposal.state).toBe('UNSIGNED');
  const p=await db.managementOperation.findUniqueOrThrow({where:{id:proposal.operationId}});
  const data=Transaction.from(p.transaction).getData();
  const pure=(index:number)=>data.inputs[index]!.Pure!.bytes;
  const vec=bcs.vector(bcs.u8()),vectors=bcs.vector(vec);
  const scheduleType=bcs.struct('FulfillmentTerms',{agreement:bcs.Address,award:vec,commercial:vec,lines:vectors,units:vectors,limits:bcs.vector(bcs.u64()),
    partial:bcs.bool(),delivery_start:bcs.u64(),delivery_end:bcs.u64(),inspection_ms:bcs.u64(),challenge_ms:bcs.u64(),location:vec,inspection:vec,acceptance:vec});
  const award=Buffer.from(current.awardId.replaceAll('-',''),'hex');
  const schedule={agreement:addr(21),award,commercial:Buffer.from(typedCommitment(actor(buyer),actor(supplier),award,quote.totalMist,current.manifestDigest),'hex'),
    lines:vectors.fromBase64(pure(3)),units:vectors.fromBase64(pure(4)),limits:bcs.vector(bcs.u64()).fromBase64(pure(5)),partial:true,
    delivery_start:bcs.u64().fromBase64(pure(7)),delivery_end:bcs.u64().fromBase64(pure(8)),inspection_ms:bcs.u64().fromBase64(pure(9)),
    challenge_ms:bcs.u64().fromBase64(pure(10)),location:vec.fromBase64(pure(11)),inspection:vec.fromBase64(pure(12)),acceptance:vec.fromBase64(pure(13))};
  const digest=createHash('sha256').update('suiprocure.fulfillment.v1\n').update(scheduleType.serialize(schedule).toBytes()).digest();
  const proposalType=bcs.struct('Proposal',{id:bcs.Address,terms:scheduleType,digest:vec,signer:bcs.Address,nonce:bcs.u64(),expires:bcs.u64()});
  const output=object(addr(92),addr(91)+'::terms::FulfillmentProposal',proposalType.serialize({id:addr(92),terms:schedule,digest,
    signer:actor(supplier),nonce:0,expires:bcs.u64().fromBase64(pure(14))}).toBase64());
  await checkpoint(p.id,output,undefined,supplier);
  const ratify=(await post(buyer,buyer,'buyer/rfqs/'+id+'/prepare-fulfillment',{digest:current.manifestDigest})).json();
  expect(ratify.state).toBe('UNSIGNED');
  const ledger=bcs.struct('Field',{id:bcs.Address,name:bcs.bool(),value:bcs.struct('Ledger',{terms:scheduleType,digest:vec,allocated:bcs.vector(bcs.u64())})});
  const fieldType='0x2::dynamic_field::Field<'+addr(91)+'::terms::FulfillmentKey,'+addr(91)+'::terms::FulfillmentLedger>';
  const field=(allocated:number[])=>object(addr(93),fieldType,ledger.serialize({id:addr(93),name:false,value:{terms:schedule,digest,allocated}}).toBase64());
  await checkpoint(ratify.operationId,field([0,0]),field([1,0]),buyer,'CONFIRMED_AND_PROJECTED');
  const planPath='supplier/awards/'+current.awardId+'/shipments/plan';
  const lot={id:org(72).slice(0,-12)+randomBytes(6).toString('hex'),lineId:'L1',quantity:'100'};
  const plans=await Promise.all([lot,{...lot,id:org(72).slice(0,-12)+randomBytes(6).toString('hex')}].map(input=>post(supplier,supplier,planPath,input)));
  expect(plans.map(p=>p.statusCode).sort()).toEqual([200,409]);
  const acceptedPlan=plans.find(p=>p.statusCode===200)!.json();
  expect((await post(supplier,supplier,planPath,{...lot,id:acceptedPlan.id})).json()).toEqual(acceptedPlan);
  expect((await post(second,second,planPath,lot)).statusCode).toBe(404);
  // Controlled provider models a funded/active agreement only in this fixture.
  process.env.SUI_TESTNET_ESCROW_PACKAGE_ID=addr(94);
  const finance=(side:string,stage:string,extra:object={})=>{const orgId=side==='buyer'?buyer:supplier;return post(orgId,orgId,side+'/finance/'+stage,{award:current.awardId,...extra});};
  const allocation=[quote.totalMist,'0'];
  const offer=(await finance('supplier','offer',{buyerRecipient:addr(95),supplierRecipient:addr(96),totals:allocation})).json();
  expect(offer.state).toBe('UNSIGNED');
  const settlement=bcs.struct('Schedule',{agreement:bcs.Address,fulfillment:vec,buyer_recipient:bcs.Address,supplier_recipient:bcs.Address,line_totals:bcs.vector(bcs.u64())});
  const agreed={agreement:addr(21),fulfillment:digest,buyer_recipient:addr(95),supplier_recipient:addr(96),line_totals:allocation};
  const termsOffer=bcs.struct('Offer',{id:bcs.Address,schedule:settlement,signer:bcs.Address,nonce:bcs.u64(),expires:bcs.u64()});
  const offerOp=await db.managementOperation.findUniqueOrThrow({where:{id:offer.operationId}});
  const exp=bcs.u64().fromBase64(Transaction.from(offerOp.transaction).getData().inputs[6]!.Pure!.bytes);
  await checkpoint(offer.operationId,object(addr(97),addr(94)+'::escrow::Offer',termsOffer.serialize({id:addr(97),schedule:agreed,signer:actor(supplier),nonce:0,expires:exp}).toBase64()),undefined,supplier,'CONFIRMED_AND_PROJECTED');
  const funding=(await finance('buyer','fund')).json();
  expect(funding.state).toBe('UNSIGNED');
  const escrow=bcs.struct('Escrow',{id:bcs.Address,schedule:settlement,principal:bcs.u64(),limits:bcs.vector(bcs.u64()),settled:bcs.vector(bcs.u64()),
    funds:bcs.u64(),paid:bcs.u64(),refunded:bcs.u64(),closed:bcs.bool()});
  const custody=(q:number,paid:bigint,refunded=0n)=>object(addr(98),addr(94)+'::escrow::Escrow',escrow.serialize({id:addr(98),schedule:agreed,principal:quote.totalMist,
    limits:schedule.limits,settled:[q,0],funds:BigInt(quote.totalMist)-paid-refunded,paid,refunded,closed:false}).toBase64());
  await checkpoint(funding.operationId,custody(0,0n),custody(0,1n),buyer,'CONFIRMED_AND_PROJECTED');
  expect((await finance('buyer','fund')).statusCode).toBe(409);
  const activatedAgreements=new Set((await db.financialOperation.findMany({where:{id:funding.operationId,checkpoint:{not:null}}})).map(f=>f.agreement));
  const lotId=acceptedPlan.id,lotBytes=Buffer.from(lotId.replaceAll('-',''),'hex').toString('base64');
  const time=Date.now();
  const endpoint=(side:string,stage:string)=>side+'/awards/'+current.awardId+'/delivery/'+stage;
  async function transition(stage:string,side:string,body:Record<string,unknown>,values:Record<string,unknown>){
    const orgId=side==='supplier'?supplier:buyer;
    const result=await post(orgId,orgId,endpoint(side,stage),{lot:lotId,...body});
    expect(result.statusCode).toBe(200);
    const kind=stage.endsWith('_reinspection')?'delivery::RevisionObserved':stage==='accept'?'delivery::AcceptanceRecorded':stage==='dispatch'?'terms::ShipmentDispatched':'delivery::DeliveryObserved';
    const signer=actor(orgId);
    expect(activatedAgreements.has(addr(21))).toBe(true);
    await checkpoint(result.json().operationId,field([0,0]),undefined,orgId,'CONFIRMED_AND_PROJECTED',{sender:{address:signer},
      contents:{type:{repr:addr(91)+'::'+kind},json:{agreement:addr(21),lot:lotBytes,signer,time_ms:String(time),...values}}});
  }
  expect((await post(second,second,endpoint('supplier','dispatch'),{lot:lotId})).statusCode).toBe(403);
  await transition('dispatch','supplier',{}, {commitment:digest.toString('base64'),quantities:['100','0']});
  const evidence={document:policyObject,version:'2',manifest:Buffer.from(v2.manifestDigest.slice(7),'hex').toString('base64')};
  const attach={evidenceId:v2.id};
  expect((await post(buyer,buyer,endpoint('buyer','receive'),{lot:lotId,...attach,quantities:['101','0']})).statusCode).toBe(409);
  await transition('receive','buyer',{...attach,quantities:['95','0']},{...evidence,stage:1,quantities:['95','0'],rejected:[],contested:[]});
  // Additional certified document versions represent separate inspection and challenge evidence.
  async function evidenceFixture(index:number,owner=buyer){
    const original=await db.evidenceVersion.findUniqueOrThrow({where:{id:attestation.id}});
    const upload=await db.evidenceUpload.findUniqueOrThrow({where:{id:original.documentId}});
    const key=org(77).slice(0,-12)+randomBytes(6).toString('hex');
    const manifestDigest='sha256:'+randomBytes(32).toString('hex');
    const policyObject='0x'+randomBytes(32).toString('hex');
    const opId=crypto.randomUUID();
    await db.managementOperation.create({data:{id:opId,action:'evidence_record',wallet:actor(buyer),organization:buyer,authorityId:actor(buyer),generation:'1',transaction:'synthetic',state:'STEP_CONFIRMED',manifestDigest}});
    await db.evidenceUpload.create({data:{...upload,id:key,policyObject,operationId:opId}});
    await db.evidenceVersion.create({data:{...original,organization:owner,id:key,documentId:key,manifestDigest,statement:'synthetic fixture '+index,signature:'synthetic'}});
    return {input:{evidenceId:key},event:{document:policyObject,version:'1',manifest:Buffer.from(manifestDigest.slice(7),'hex').toString('base64')}};
  }
  const shipmentEvidence=await evidenceFixture(1,supplier);
  for(const [sequence,[stage,signer,recipient]] of ([
    ['assign',supplier,outsider],['pickup',outsider,outsider],['handover',outsider,second],
    ['pickup',second,second],['deliver',second,second]] as const).entries()){
    const payload={lot:lotId,sequence,stage,carrier:recipient,wallet:actor(recipient),...shipmentEvidence.input};
    const prepare=()=>post(signer,signer,'delivery/custody',payload);
    expect((await post(buyer,buyer,'delivery/custody',payload)).statusCode).toBe(403);
    const op=await prepare();expect(op.statusCode,op.body).toBe(200);
    expect((await prepare()).statusCode).toBe(409);
    const key=op.json().operationId;
    await checkpoint(key,field([0,0]),undefined,signer,'CONFIRMED_AND_PROJECTED',{sender:{address:actor(signer)},
      contents:{type:{repr:addr(91)+'::custody::Observation'},json:{agreement:addr(21),lot:lotBytes,
        event:Buffer.from(key.replaceAll('-',''),'hex').toString('base64'),actor:actor(signer),organization:actor(signer),
        carrier:actor(recipient),wallet:actor(recipient),sequence:String(sequence),stage:['assign','pickup','handover','deliver'].indexOf(stage),
        quantities:['100','0'],...shipmentEvidence.event}}});
  }
  const custodyHistory=(await post(second,second,'delivery/custody/history')).json().filter((h:{lot:string})=>h.lot===lotId);
  expect(custodyHistory.map((h:{stage:string})=>h.stage)).toEqual(['assign','pickup','handover','pickup','deliver']);
  expect(custodyHistory.every((h:{checkpoint:string})=>h.checkpoint==='12')).toBe(true);
  expect((await post(buyer,buyer,'delivery/custody/history')).json()).toEqual([]);
  const inspectionEvidence=await evidenceFixture(2),challengeEvidence=await evidenceFixture(3);
  const partition={quantities:['89','0'],rejected:['6','0'],contested:['0','0']};
  await transition('inspect','buyer',{...inspectionEvidence.input,...partition},{...inspectionEvidence.event,stage:2,...partition});
  const revisedEvidence=await evidenceFixture(12);
  const revisedPartition={quantities:['90','0'],rejected:['5','0'],contested:['0','0']};
  const expires=String(time+5000);
  const revisionProposal={...revisedEvidence.input,...revisedPartition,sequence:1,expires};
  const revisionEvent={...revisedEvidence.event,...revisedPartition,sequence:'1',expires,revision:'2',historical:false};
  expect((await post(second,second,endpoint('supplier','request_reinspection'),{lot:lotId,...revisionProposal})).statusCode).toBe(403);
  expect((await post(buyer,buyer,endpoint('buyer','request_reinspection'),{lot:lotId,...revisionProposal,rejected:['6','0']})).statusCode).toBe(409);
  await transition('request_reinspection','buyer',revisionProposal,{...revisionEvent,stage:5});
  await transition('consent_reinspection','buyer',{sequence:1},{...revisionEvent,stage:6});
  expect((await post(buyer,buyer,endpoint('buyer','consent_reinspection'),{lot:lotId,sequence:1})).statusCode).toBe(403);
  expect((await post(buyer,buyer,endpoint('buyer','accept'),{lot:lotId})).statusCode).toBe(409);
  await transition('challenge','buyer',{...challengeEvidence.input,quantities:['8','0'],rejected:['1','0']},
    {...challengeEvidence.event,stage:3,quantities:['8','0'],rejected:['1','0'],contested:['9','0']});
  await new Promise(resolve=>setTimeout(resolve,Math.max(0,time+5001-Date.now())));
  // Session validity is evaluated independently from the synthetic Move clock.
  await db.walletSession.updateMany({where:{wallet:actor(buyer)},data:{expiresAt:new Date(time+172900000)}});
  await transition('accept','buyer',{}, {accepted:['82','0'],rejected:['4','0'],contested:['9','0'],time_ms:String(time+5001)});
  expect((await post(buyer,buyer,endpoint('buyer','accept'),{lot:lotId})).statusCode).toBe(409);
  const library=(await post(buyer,buyer,'delivery/buyer/library')).json();
  const projected=library.find((r:{lot:string})=>r.lot===lotId);
  expect(projected.challengeDeadline).toBe(String(time+5000));
  expect(projected.history.find((h:{stage:string})=>h.stage==='inspect').quantities).toEqual(['89','0']);
  expect(projected.history.find((h:{stage:string})=>h.stage==='consent_reinspection').quantities).toEqual(['90','0']);
  expect(projected.lines[0].outstanding).toBe('68');
  expect(projected.history.map((h:{stage:string})=>h.stage).sort()).toEqual(['accept','challenge','consent_reinspection','dispatch','inspect','receive','request_reinspection']);
  const submission=await evidenceFixture(4);
  await transition('submit_evidence','buyer',submission.input,{...submission.event,stage:4,quantities:[],rejected:[],contested:[]});
  expect((await post(buyer,buyer,endpoint('buyer','submit_evidence'),{lot:lotId,...submission.input})).statusCode).toBe(409);
  const requests=await Promise.all([1,2].map(()=>finance('supplier','payout',{lot:lotId})));
  expect(requests[0]!.json().operationId).toBe(requests[1]!.json().operationId);
  const paid=BigInt(quote.totalMist)*82n/150n;
  await checkpoint(requests[0]!.json().operationId,custody(82,paid),custody(83,paid),supplier,'CONFIRMED_AND_PROJECTED');
  const note=await evidenceFixture(13),noteExpiry=String(Date.now()+60000);
  const annotated={quantities:['95','0'],rejected:['0','0'],contested:['0','0']};
  const annotation={...note.event,...annotated,sequence:'2',revision:'3',expires:noteExpiry,historical:true,time_ms:String(Date.now())};
  await transition('request_reinspection','buyer',{...note.input,...annotated,sequence:2,expires:noteExpiry},{...annotation,stage:5});
  await transition('consent_reinspection','buyer',{sequence:2},{...annotation,stage:6});
  const balances=(await finance('buyer','overview')).json();
  expect(balances.paid).toBe(String(paid));
  expect(BigInt(balances.paid)+BigInt(balances.locked)).toBe(BigInt(quote.totalMist));
  expect((await finance('supplier','payout',{lot:lotId})).statusCode).toBe(409);
  if(!withPanel){
    const amend=(side:string,stage:string,body:object)=>post(side==='supplier'?supplier:buyer,side==='supplier'?supplier:buyer,
      'delivery/amendments/'+side+'/'+stage,{award:current.awardId,...body});
    const oldTotal=BigInt(quote.totalMist),freed=oldTotal-oldTotal*100n/150n;
    const input={version:2,remaining:['65','0'],totals:[String(freed+13n),'0'],specification:'ab'.repeat(32),expires:String(Date.now()+60000)};
    const proposed=await amend('supplier','propose',input);
    expect(proposed.statusCode,proposed.body).toBe(200);
    const {terms:t,commitment,operationId}=proposed.json();
    expect(t.allocated).toEqual(['100','0']);expect(t.deposit).toBe('13');
    const proposal=addr(111),ref={version:2,commitment};
    const principal=oldTotal+13n;
    const event=(stage:number,wallet:string,value:bigint)=>({sender:{address:wallet},contents:{type:{repr:addr(94)+'::escrow::AmendmentObserved'},
      json:{terms:{...t,previous:Buffer.from(t.previous,'hex').toString('base64'),specification:Buffer.from(t.specification,'hex').toString('base64')},
        stage,proposal,signer:wallet,commitment:Buffer.from(commitment,'hex').toString('base64'),
        principal:String(value),paid:String(paid),refunded:'0',locked:String(value-paid)}}});
    await checkpoint(operationId,field([0,0]),undefined,supplier,'CONFIRMED_AND_PROJECTED',event(1,actor(supplier),oldTotal));
    expect((await amend('buyer','activate',ref)).statusCode).toBe(409);
    const consent=await amend('inspector','inspect',ref);
    expect(consent.statusCode,consent.body).toBe(200);
    await checkpoint(consent.json().operationId,field([0,0]),undefined,buyer,'CONFIRMED_AND_PROJECTED',event(2,actor(buyer),oldTotal));
    const activation=await amend('buyer','activate',ref);
    expect(activation.statusCode,activation.body).toBe(200);
    const vault=object(addr(98),addr(94)+'::escrow::Escrow',escrow.serialize({id:addr(98),schedule:agreed,principal,
      limits:schedule.limits,settled:[82,0],funds:principal-paid,paid,refunded:0,closed:false}).toBase64());
    await checkpoint(activation.json().operationId,vault,custody(82,paid),buyer,'CONFIRMED_AND_PROJECTED',event(3,actor(buyer),principal));
    expect((await amend('buyer','activate',ref)).statusCode).toBe(409);
    const after=(await finance('buyer','overview')).json();
    const nextLot=org(851);
    expect((await post(supplier,supplier,planPath,{...lot,id:nextLot,quantity:'66'})).statusCode).toBe(409);
    expect((await post(supplier,supplier,planPath,{...lot,id:nextLot,quantity:'65'})).statusCode).toBe(200);
    const nextDispatch=await post(supplier,supplier,endpoint('supplier','dispatch'),{lot:nextLot});
    expect(nextDispatch.statusCode,nextDispatch.body).toBe(200);
    await checkpoint(nextDispatch.json().operationId,field([0,0]),undefined,supplier,'CONFIRMED_AND_PROJECTED',{
      sender:{address:actor(supplier)},contents:{type:{repr:addr(91)+'::terms::ShipmentDispatched'},json:{signer:actor(supplier),
        agreement:addr(21),lot:Buffer.from(nextLot.replaceAll('-',''),'hex').toString('base64'),time_ms:String(Date.now()),
        commitment:Buffer.from(commitment,'hex').toString('base64'),quantities:['65','0']}}});
    expect((await db.deliveryOperation.findUniqueOrThrow({where:{id:nextDispatch.json().operationId}})).revision).toBe(2);
    expect(after.lines[0].reserved).toBe(balances.lines[0].reserved);
    expect(after.paid).toBe(balances.paid);expect(after.principal).toBe(String(principal));
    expect(BigInt(after.locked)+paid).toBe(principal);
  }
  if(withPanel){
    const pkg=addr(90),caseId=fixtureCase,day=86400000;
    process.env.SUI_TESTNET_DISPUTE_PACKAGE_ID=pkg;
    const held=BigInt(quote.totalMist)*91n/150n-paid;
    await db.walletSession.updateMany({where:{tokenHash:createHash("sha256").update(tokens.get(buyer)!).digest("hex")},data:{expiresAt:new Date(Date.now()+45*day)}});
    if(joint)await db.walletSession.updateMany({where:{wallet:actor(supplier)},data:{expiresAt:new Date(Date.now()+45*day)}});
    const openAt=Date.now()-(adjudicate?Number(panelPolicy.exchangeMs)+100:0),openVotes=openAt+Number(panelPolicy.exchangeMs),primaryEnd=openVotes+7*day;
    const alternateEnd=primaryEnd+14*day,defaultAt=alternateEnd+14*day,appealEnd=defaultAt+3*day;
    const api=(stage:string,subject=buyer)=>post(subject,subject,'buyer/disputes',{award:current.awardId,lot:lotId,stage,
      ...(['open','appeal_conflict'].includes(stage)?submission.input:{}),...(stage==='appeal_conflict'?{voter:panelPolicy.primary[0]}:{})});
    expect((await api('open',second)).statusCode).toBe(403);
    const until=(stage:string,now:number)=>{const clock=vi.spyOn(Date,'now').mockReturnValue(now);
      return api(stage).finally(()=>clock.mockRestore());};
    const reason='The supported portion is payable to the supplier.';
    const reasonDigest=createHash('sha256').update(reason).digest('hex');
    const supplierShare=adjudicate||joint?held/3n:0n,buyerShare=held-supplierShare;
    const decision=adjudicate||joint?Buffer.from(voteDigest(addr(21),Array.from(Buffer.from(lotBytes,'base64')),String(supplierShare),String(buyerShare),reasonDigest),'hex'):Buffer.alloc(32,42);
    if(adjudicate){
      vi.spyOn(panelProvider,'query').mockImplementation(options=>adjudicationProvider!.query(options));
      for(const wallet of [...panelPolicy.primary,...panelPolicy.alternate]){
        const token=randomBytes(32).toString('hex');tokens.set(wallet,token);
        await db.walletSession.create({data:{tokenHash:createHash('sha256').update(token).digest('hex'),wallet,requestedOrganization:buyer,expiresAt:new Date(Date.now()+45*day)}});
      }
    }
    let votes=0;
    let inAppeal=false;
    if(adjudicate){
      vi.spyOn(declarationProvider,'query').mockImplementation(options=>adjudicationProvider!.query(options));
      const signer=panelPolicy.primary[0]!;
      // A new independent declaration for this test's other award.
      const award=split.json().awardId;
      const submit=()=>app.inject({method:'POST',url:'/v1/auth/panel/declarations',headers:{
        origin:'http://localhost:3000',cookie:'__Host-suiprocure='+tokens.get(signer)},payload:{award,conflict:false}});
      declarationMode='missing';
      const prepared=await submit();
      expect(prepared.statusCode,prepared.body).toBe(200);
      expect((await submit()).json().operationId).toBe(prepared.json().operationId);
      const id=prepared.json().operationId;
      const op=await db.managementOperation.findUniqueOrThrow({where:{id}});
      const data=Transaction.from(op.transaction).getData();
      expect(data.sender).toBe(signer);
      expect(data.commands[0]?.MoveCall?.function).toBe('declare');
      expect(data.inputs[3]?.Pure?.bytes).toBe(bcs.vector(bcs.u8()).serialize(Buffer.from(award.replaceAll('-',''),'hex')).toBase64());
      const empty=object(addr(128),addr(80)+'::arbitrator::Trust','');
      // The matching transaction receipt alone cannot confirm an absent declaration.
      await checkpoint(id,empty,undefined,signer,'PENDING');
      declarationMode='clear';
      const pending=await db.managementOperation.findUniqueOrThrow({where:{id}});
      const proof=await import('../src/declarations.js');
      expect(await proof.declarationReceipt(pending,12,adjudicationProvider)).toBe(true);
      // A conflicting field is independently rejected at the same checkpoint.
      declarationMode='conflict';expect(await proof.declarationReceipt(pending,12,adjudicationProvider)).toBe(false);
      declarationMode='clear';declarationHead=2;
    }
    let proposalId='';
    const steps=joint?[['open',1,openAt],['escalate',3,primaryEnd],['propose_joint',0,alternateEnd],['countersign_joint',6,alternateEnd+1],['settle',5,alternateEnd+1+3*day]] as const:appeal?[['open',1,openAt],['cast',2,openVotes],['cast',2,openVotes+1],['appeal_conflict',4,openVotes+2],
      ['cast',2,openVotes+3],['cast',2,openVotes+4],['settle',5,openVotes+4+3*day]] as const:adjudicate?[['open',1,openAt],['cast',2,openVotes],['cast',2,openVotes+1],['settle',5,openVotes+1+3*day]] as const:
        [['open',1,openAt],['escalate',3,primaryEnd],['default_buyer',7,defaultAt],['settle',5,appealEnd]] as const;
    for(const [stage,action,at] of steps){
      if(stage==='settle')expect((await until(stage,at-1)).statusCode).toBe(409);
      const roster=inAppeal?panelPolicy.alternate:panelPolicy.primary;
      const signer=stage==='cast'?roster[votes]!:stage==='countersign_joint'?supplier:buyer;
      const actorAddress=stage==='cast'?signer:actor(signer);
      const vote=()=>app.inject({method:'POST',url:'/v1/auth/panel/cases',headers:{origin:'http://localhost:3000',cookie:'__Host-suiprocure='+tokens.get(signer)},
        payload:{caseId,supplierMist:String(supplierShare),reason}});
      // Advance only the authenticated fixture ballot opening. Production uses the verified chain clock and deadline.
      if(stage==='cast'){
        const access=(token:string)=>app.inject({method:'POST',url:'/v1/auth/panel/cases',
          headers:{origin:'http://localhost:3000',cookie:'__Host-suiprocure='+token},payload:{caseId,documents:true}});
        expect((await access(tokens.get(buyer)!)).statusCode).toBe(403);
        panelFault='suspended';
        expect((await access(tokens.get(signer)!)).statusCode).toBe(403);
        panelFault='';
        expect((await access(tokens.get(signer)!)).json().documents).toEqual([]);
      }
      const jointAction=async()=>{
        const clock=vi.spyOn(Date,'now').mockReturnValue(at);
        try{return await post(signer,signer,(signer===supplier?'supplier':'buyer')+'/disputes',{award:current.awardId,lot:lotId,stage,
          ...(stage==='propose_joint'?{supplierMist:String(supplierShare),reason}:{offerId:proposalId})});}finally{clock.mockRestore();}
      };
      const response=stage==='cast'?await vote():stage==='propose_joint'||stage==='countersign_joint'?await jointAction():await until(stage,at);
      expect(response.statusCode,stage+response.body).toBe(200);
      if(stage==='propose_joint'){
        proposalId=response.json().operationId;
        const layout=bcs.struct('JointOffer',{id:bcs.Address,case_id:bcs.Address,org:bcs.Address,nonce:bcs.u64(),signer:bcs.Address,supplier:bcs.u64(),buyer:bcs.u64(),reason:bcs.vector(bcs.u8())});
        const data=Transaction.from((await db.managementOperation.findUniqueOrThrow({where:{id:proposalId}})).transaction).getData();
        const arg=data.commands[0]!.MoveCall!.arguments[3]!;
        if(arg.$kind!=='Input')throw Error('Missing grant');
        const nonce=bcs.u64().fromBase64(data.inputs[arg.Input]!.Pure!.bytes);
        const output=object(addr(126),pkg+'::dispute::JointOffer',layout.serialize({id:addr(126),case_id:caseId,org:actor(buyer),
          nonce,signer:actor(buyer),supplier:String(supplierShare),buyer:String(buyerShare),reason:Buffer.from(reasonDigest,'hex')}).toBase64());
        await checkpoint(proposalId,output,undefined,buyer,'CONFIRMED_AND_PROJECTED');
        continue;
      }
      if(stage==='appeal_conflict'){inAppeal=true;votes=0;}
      if(stage==='cast')votes++;
      const terminal=stage==='settle'||stage==='default_buyer'||stage==='countersign_joint'||votes===2;
      const alt=inAppeal||!adjudicate&&stage!=='open',lot=Buffer.from(lotBytes,'base64');
      const record={id:caseId,agreement:addr(21),buyer:actor(buyer),supplier:actor(supplier),escrow:addr(98),trust:panelPolicy.trust,
        award:Buffer.from(current.awardId.replaceAll('-',''),'hex'),lot,held:String(held),alternate:panelPolicy.alternate,round:alt?1:0,
        ballot:{agreement:addr(21),lot,held:String(held),panel:alt?panelPolicy.alternate:panelPolicy.primary,opens:String(inAppeal?openVotes+2:alt?primaryEnd:openVotes),
          deadline:String(inAppeal?openVotes+2+14*day:alt?alternateEnd:primaryEnd),appeal_ms:String(3*day),voters:(alt?panelPolicy.alternate:panelPolicy.primary).slice(0,votes),choices:Array(votes).fill(decision),provisional:terminal?decision:[],appeal_until:terminal?String(joint?alternateEnd+1+3*day:inAppeal?openVotes+4+3*day:adjudicate?openVotes+1+3*day:appealEnd):'0'},
        supplier_mist:terminal?String(supplierShare):'0',buyer_mist:terminal?String(buyerShare):'0',settled:stage==='settle'};
      const output=object(caseId,pkg+'::dispute::Case',caseLayout.serialize(record).toBase64());
      const wrong=object(caseId,pkg+'::dispute::Case',caseLayout.serialize({...record,escrow:addr(123)}).toBase64());
      const events:object[]=[{sender:{address:actorAddress},contents:{type:{repr:pkg+'::dispute::CaseEvent'},json:{
        action,actor:actorAddress,agreement:addr(21),lot:lotBytes,case_id:caseId,at:String(at),reason:['open','appeal_conflict'].includes(stage)?submission.event.manifest:['cast','countersign_joint'].includes(stage)?Buffer.from(reasonDigest,'hex').toString('base64'):''}}}];
      if(stage==='settle')for(const [n,recipient,amount] of [[5,addr(96),String(supplierShare)],[6,addr(95),String(buyerShare)]] as const)
        events.push({sender:{address:actorAddress},contents:{type:{repr:addr(94)+'::escrow::FinancialEvent'},json:{
          actor:actorAddress,action:n,recipient,amount,agreement:addr(21),escrow:addr(98),principal:quote.totalMist,
          paid:String(paid+supplierShare),refunded:String(buyerShare),locked:String(BigInt(quote.totalMist)-paid-held)}}});
      await checkpoint(response.json().operationId,output,wrong,signer,'CONFIRMED_AND_PROJECTED',events,stage==='settle'?[custody(82,paid+supplierShare,buyerShare)]:[]);
      caseBcs=output.asMoveObject.contents.bcs;
      if(adjudicate&&stage==='open'){
        const expires=Date.now()+60000;
        const disclosure=bcs.struct('Disclosure',{owner:bcs.Address,manifest:bcs.vector(bcs.u8()),expires:bcs.u64()});
        const encoded=(ms:number)=>disclosure.serialize({owner:actor(buyer),manifest:Buffer.from(v2.manifestDigest.slice(7),'hex'),expires:ms}).toBase64();
        const authorize=async(stage:'disclose'|'withdraw_disclosure')=>{
          const response=await post(buyer,buyer,'buyer/disputes',{award:current.awardId,lot:lotId,stage,evidenceId:v2.id,expires:String(expires)});
          expect(response.statusCode,response.body).toBe(200);
          await checkpoint(response.json().operationId,output,wrong,buyer,'CONFIRMED_AND_PROJECTED',[{sender:{address:actor(buyer)},contents:{
            type:{repr:pkg+'::dispute::CaseEvent'},json:{action:stage==='disclose'?8:9,actor:actor(buyer),agreement:addr(21),lot:lotBytes,case_id:caseId,
              at:String(openAt+1),reason:Buffer.from(v2.manifestDigest.slice(7),'hex').toString('base64')}}}]);
          disclosureValue=stage==='disclose'?encoded(expires):null;
        };
        const download=async(wallet:string,blob:Uint8Array)=>{
          const r=await app.inject({method:'POST',url:'/v1/auth/panel/cases',headers:{origin:'http://localhost:3000',cookie:'__Host-suiprocure='+tokens.get(wallet)},
            payload:{caseId,documents:true}});
          if(r.statusCode!==200)throw Error('Panel access denied');
          const doc=r.json().documents.find((d:{id:string})=>d.id===v2.id);
          if(!doc||await manifestDigest(doc.manifest)!==doc.manifestDigest)throw Error('Disclosure unavailable');
          return decryptProtectedBlob(blob,revisedContext,{...doc.manifest.artifacts[0],protectedBlobDigest:doc.manifest.protectedBlobDigest},
            async envelope=>new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:replacementIv},kek,new Uint8Array(envelope))));
        };
        const wallet=panelPolicy.primary[0]!,blob=syntheticStorage.get(revisedBlob)!;
        await authorize('disclose');
        expect(await download(wallet,blob)).toEqual(revisedText);
        for(const offset of [20,blob.length-1]){
          const changed=blob.slice();changed[offset]=changed[offset]!^1;
          await expect(download(wallet,changed)).rejects.toThrow('integrity');
        }
        await expect(download(panelPolicy.alternate[0]!,blob)).rejects.toThrow('denied');
        panelFault='revoked';await expect(download(wallet,blob)).rejects.toThrow('denied');panelFault='';
        disclosureValue=encoded(Date.now()-1);await expect(download(wallet,blob)).rejects.toThrow('unavailable');
        disclosureValue=encoded(expires);
        await authorize('withdraw_disclosure');await expect(download(wallet,blob)).rejects.toThrow('unavailable');
      }
    }
    expect((await finance('buyer','overview')).json()).toMatchObject({paid:String(paid+supplierShare),refunded:String(buyerShare),locked:String(BigInt(quote.totalMist)-paid-held)});
    const intelligence=(await post(buyer,buyer,'buyer/intelligence',{award:current.awardId})).json();
    expect(intelligence.obligations[0]).toMatchObject({accepted:'82',outstanding:'68'});
    expect(intelligence.findings).toEqual(expect.arrayContaining([expect.objectContaining({category:'Inspection discrepancy'}),
      expect.objectContaining({category:'Dispute history',detail:expect.stringContaining('settle')})]));
    expect(intelligence.model.status).toBe('NOT_REQUESTED');
    const receiptRow=await db.deliveryOperation.findFirstOrThrow({where:{awardId:current.awardId,stage:'receive'}});
    const deliveryEnd=BigInt(JSON.parse(terms).deliveryEndMs);
    for(const offset of [0n,1n]){
      await db.deliveryOperation.update({where:{id:receiptRow.id},data:{observedAt:deliveryEnd+offset}});
      const review=(await post(buyer,buyer,'buyer/intelligence',{award:current.awardId})).json();
      expect(review.findings.some((f:{category:string;source:string})=>f.category==='Late receipt'&&f.source===receiptRow.id)).toBe(offset===1n);
      expect(review.obligations).toEqual(intelligence.obligations);
    }
    await db.deliveryOperation.update({where:{id:receiptRow.id},data:{observedAt:receiptRow.observedAt}});
    const hiddenDigest='sha256:'+randomBytes(32).toString('hex');
    const version=await db.evidenceVersion.findUniqueOrThrow({where:{id:attestation.id}});
    await db.evidenceVersion.create({data:{...version,id:crypto.randomUUID(),organization:supplier,version:19,manifestDigest:hiddenDigest}});
    const isolated=await post(buyer,buyer,'buyer/intelligence',{award:current.awardId,interpret:true});
    expect(isolated.statusCode).toBe(200);
    expect(isolated.body).not.toContain(hiddenDigest);
    if(process.env.M7_MODEL_TEST==='1'){
      expect(isolated.json().model.status).toBe('MODEL_INTERPRETATION');
      expect(isolated.json().findings.some((f:{source:string})=>f.source===isolated.json().model.source)).toBe(true);
    }
    expect((await post(supplier,buyer,'buyer/intelligence',{award:current.awardId})).statusCode).toBe(403);
    const view=await api('overview');
    expect(view.json().current).toMatchObject({settled:true,buyerMist:String(buyerShare),supplierMist:String(supplierShare)});
    expect((await api('settle')).statusCode).toBe(409);
  }
  vi.restoreAllMocks();
 }finally{vi.unstubAllEnvs();await app.close();await db.$disconnect();}
},40000);
