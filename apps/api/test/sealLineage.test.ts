import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {afterEach,expect,it,vi} from 'vitest';
import {Transaction} from '@mysten/sui/transactions';
import {Ed25519Keypair} from '@mysten/sui/keypairs/ed25519';
import {historicalPolicyDigest,matchesSealPolicy,independentServers,committeeV1,evidenceHash,protectedBlob} from '@suiprocure/contracts';
import {EncryptedObject,SealClient} from '../../web/node_modules/@mysten/seal';
import {blobIdFromInt} from '../../web/node_modules/@mysten/walrus';
import {evidenceStorage} from '../../web/src/app/evidence/storage';

const original='0x6d686696497ba48b2daca629fc21c6c57595dff48ee40849212e189eff35fcfd';
const addr=(i:number)=>'0x'+i.toString(16).padStart(64,'0');
const successor=addr(20),doc=addr(30),servers=[...independentServers];
const key=new Ed25519Keypair();
async function verifyTestSession(input:{address:string;personalMessage:Uint8Array;signature:string}){
  const {verifyPersonalMessageSignature}=await import('@mysten/sui/verify');
  try{return (await verifyPersonalMessageSignature(input.personalMessage,input.signature,{offline:true})).toSuiAddress()===input.address;}catch{return false;}
}
const getPackage=vi.fn();
const committeeRecord=Buffer.from(readFileSync(new URL('./fixtures/committee-v1.hex',import.meta.url),'utf8').trim(),'hex');
// Only the controlled provider's ephemeral group key differs from the public metadata fixture.
const testing=vi.hoisted(()=>({groupKeyHash:''}));
vi.mock('@suiprocure/contracts',async importOriginal=>{
  const actual=await importOriginal<typeof import('@suiprocure/contracts')>();
  return {...actual,committeeV1:{...actual.committeeV1,get publicKeyHash(){return testing.groupKeyHash||actual.committeeV1.publicKeyHash;}}};
});
const resumed=vi.fn(async(_bytes:Uint8Array,_object:string)=>({certificate:'controlled-certificate'}));
let blob:Uint8Array;
vi.mock('@mysten/sui/grpc',()=>({SuiGrpcClient:class {
  $extend(){return this;}
  core={
    getDynamicField:async()=>({dynamicField:{value:{bcs:committeeRecord}}}),
    getChainIdentifier:async()=>({chainIdentifier:'69WiPg3DAQiwdxfncX6wYQ2siKwAe6L9BZthQea3JNMD'}),
    getObject:async({objectId}:{objectId:string})=>({object:{version:objectId===original?'1':'2'}}),
    verifySignature:async(input:{address:string;personalMessage:Uint8Array;signature:string})=>({
      valid:await verifyTestSession(input)
    })
  };
  movePackageService={getPackage};
  walrus={
    writeBlobFlow:(input:{blob:Uint8Array;resume?:{blobObjectId:string}})=>({
      encode:async()=>({step:'encoded',blobId:blobIdFromInt('7'),rootHash:createHash('sha256').update(input.blob).digest('base64'),unencodedSize:input.blob.length}),
      upload:()=>resumed(input.blob,input.resume!.blobObjectId)
    }),
    readBlob:async()=>blob,
    getBlobObject:async()=>({id:addr(31),blob_id:'7',deletable:false,certified_epoch:2,storage:{start_epoch:1,end_epoch:4}}),
    stakingState:async()=>({epoch:3})
  };
}}));
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();vi.unstubAllEnvs();});

it.each(['independent-v1','committee-v1'])('binds %s reads to the signer, version, policy and current authorization',async(profile)=>{
  const isCommittee=profile===committeeV1.version;
  const selected=isCommittee?[committeeV1.objectId]:servers;
  vi.stubEnv('NEXT_PUBLIC_SUI_TESTNET_SEAL_PROFILE',profile);
  const pkg={originalId:original,storageId:successor,version:2n};
  getPackage.mockResolvedValue({response:{package:pkg}});
  const ctx={packageId:successor,agreementId:'00000000-0000-7000-8000-000000000001',agreementVersion:1,
    eventId:'00000000-0000-7000-8000-000000000002',artifactId:'A1',policyDigest:isCommittee?committeeV1.policyDigest:historicalPolicyDigest};
  const client=evidenceStorage(successor,selected,profile);
  const builds:Transaction[]=[];
  vi.spyOn(Transaction.prototype,'build').mockImplementation(async function(this:Transaction,options){
    expect(options?.onlyTransactionKind).toBe(true);
    builds.push(this);return Uint8Array.of(0,builds.length);
  });
  // Emulate the three providers using independent temporary BLS keys. The SDK
  // performs envelope encryption, verifies derived keys and reconstructs the DEK.
  const dist=new URL('../../web/node_modules/@mysten/seal/dist/',import.meta.url);
  const {Scalar,G1Element,G2Element}=await import(new URL('bls12381.mjs',dist).href);
  const {hashToG1}=await import(new URL('kdf.mjs',dist).href);
  const secrets=selected.map(()=>Scalar.random());
  if(isCommittee)testing.groupKeyHash=createHash('sha256').update(G2Element.generator().multiply(secrets[0]).toBytes()).digest('hex');
  vi.spyOn(SealClient.prototype,'getKeyServers').mockResolvedValue(new Map(selected.map((id,i)=>[id,{
    objectId:id,name:id,url:isCommittee?committeeV1.aggregatorUrl:'https://provider-'+i+'.invalid',keyType:0,serverType:isCommittee?'Committee':'Independent',
    pk:G2Element.generator().multiply(secrets[i]).toBytes()
  }])));
  let granted=true;
  let fullId:Buffer;
  const release=vi.fn(async(url:string,options:RequestInit)=>{
    const index=isCommittee?0:Number(new URL(url).hostname.split('.')[0]!.slice(-1));
    if(isCommittee){
      expect(url).toBe(committeeV1.aggregatorUrl+'/v1/fetch_key');
      expect(options.redirect).toBe('error');
    }
    const request=JSON.parse(String(options.body));
    if(!granted||request.certificate.user!==key.toSuiAddress())return Response.json({error:'NoAccess'},{status:403});
    const r=Scalar.random();
    const c0=G1Element.generator().multiply(r);
    const userKey=hashToG1(fullId).multiply(secrets[index]);
    const c1=G1Element.fromBytes(Buffer.from(request.enc_key,'base64')).multiply(r).add(userKey);
    return Response.json({decryption_keys:[{id:[...fullId],encrypted_key:[c0,c1].map(p=>Buffer.from(p.toBytes()).toString('base64'))}]},
      {headers:{'X-KeyServer-Version':'0.4.1'}});
  });
  vi.stubGlobal('fetch',release);
  const plaintext=new TextEncoder().encode('fictional inspection');
  if(!isCommittee)await expect(client.prepare(plaintext,ctx,doc,2)).rejects.toThrow('policy mismatch');
  const {artifact}=await client.prepare(plaintext,ctx,doc,2,!isCommittee);
  const envelope=EncryptedObject.parse(artifact.envelope);
  expect(envelope.packageId).toBe(original);expect(envelope.threshold).toBe(isCommittee?1:2);
  fullId=Buffer.from(original.slice(2)+envelope.id,'hex');
  blob=protectedBlob(artifact);
  const digests={...artifact,protectedBlobDigest:await evidenceHash(blob)};
  const authorize=(document:string,version:number,panel=false)=>client.authorizeRead(ctx,document,version,addr(5),addr(6),'0',key.toSuiAddress(),
    async m=>(await key.signPersonalMessage(m)).signature,panel?{caseId:addr(7),trust:addr(8),buyer:addr(9),supplier:addr(10)}:undefined);
  const read=(a:Awaited<ReturnType<typeof authorize>>)=>client.readPortable(blobIdFromInt('7'),addr(31),ctx,digests,a.sessionKey,a.approvalTransaction);
  for(const panel of [false,true]){
    const approval=await authorize(doc,2,panel);
    expect(builds.at(-1)!.getData().commands[0]?.MoveCall).toMatchObject({package:successor,module:panel?'dispute':'evidence',function:panel?'seal_approve_panel':'seal_approve'});
    expect(await read(approval)).toEqual(plaintext);
    granted=false;await expect(read(approval)).rejects.toThrow();granted=true;
    const outsider=new Ed25519Keypair();
    const other=await client.authorizeRead(ctx,doc,2,addr(5),addr(6),'0',outsider.toSuiAddress(),
      async m=>(await outsider.signPersonalMessage(m)).signature,panel?{caseId:addr(7),trust:addr(8),buyer:addr(9),supplier:addr(10)}:undefined);
    await expect(read(other)).rejects.toThrow();
    approval.approvalTransaction[1]=0;
    await expect(read(approval)).rejects.toThrow('mismatch');
  }
  if(!isCommittee){
    vi.stubEnv('NEXT_PUBLIC_SUI_TESTNET_SEAL_PROFILE',committeeV1.version);
    const migrated=evidenceStorage(successor,[committeeV1.objectId],committeeV1.version);
    await migrated.verifyDraft(artifact.envelope,ctx,doc,2,ctx.policyDigest);
    await expect(migrated.verifyDraft(artifact.envelope,ctx,doc,1,ctx.policyDigest)).rejects.toThrow('mismatch');
    await expect(migrated.verifyDraft(artifact.envelope,ctx,doc,2,committeeV1.policyDigest)).rejects.toThrow('policy mismatch');
    const historical={...ctx,policyDigest:'sha256:4bbbc6a24145501964803ab0e8824955be722800f3d7c91deb6a8d1bc96e4aa3'};
    await expect(migrated.prepare(plaintext,historical,doc,2)).rejects.toThrow('policy mismatch');
    const pending=await migrated.prepare(plaintext,historical,doc,2,true);
    expect(EncryptedObject.parse(pending.artifact.envelope)).toMatchObject({threshold:2,packageId:original});
    for(const bytes of [pending.artifact.ciphertext,protectedBlob(pending.artifact)]){
      const portable=bytes!==pending.artifact.ciphertext;
      const encoded={...pending.encoded,rootHash:createHash('sha256').update(bytes).digest('base64'),unencodedSize:bytes.length};
      const saved={key:'fixture',portable,context:historical,artifact:pending.artifact,encoded};
      const check=(draft:typeof saved)=>migrated.verifySavedDraft(draft,doc,2,historical.policyDigest);
      await expect(check(saved)).resolves.toMatchObject({bytes,encoded});
      await expect(check({...saved,artifact:{...saved.artifact,ciphertext:Uint8Array.of(1)}})).rejects.toThrow('ciphertext');
      await expect(check({...saved,artifact:{...saved.artifact,ciphertextDigest:'altered'}})).rejects.toThrow('ciphertext');
      for(const difference of [{blobId:blobIdFromInt('8')},{rootHash:'altered'},{unencodedSize:0}]){
        await expect(check({...saved,encoded:{...encoded,...difference}})).rejects.toThrow('encoding mismatch');
      }
      await expect(check({...saved,portable:!portable})).rejects.toThrow('encoding mismatch');
      await expect(migrated.uploadRegistered(bytes,blobIdFromInt('7'),addr(31))).resolves.toMatchObject({certificate:'controlled-certificate'});
      expect(resumed).toHaveBeenLastCalledWith(bytes,addr(31));
    }
    await expect(migrated.uploadRegistered(pending.artifact.ciphertext,blobIdFromInt('8'),addr(31))).rejects.toThrow('differs');
    const auth=await migrated.authorizeRead(ctx,doc,2,addr(5),addr(6),'0',key.toSuiAddress(),async m=>(await key.signPersonalMessage(m)).signature);
    expect(await migrated.readPortable(blobIdFromInt('7'),addr(31),ctx,digests,auth.sessionKey,auth.approvalTransaction)).toEqual(plaintext);
  }else{
    const auth=await authorize(doc,2);
    const hash=testing.groupKeyHash;
    testing.groupKeyHash='00'.repeat(32);
    await expect(read(auth)).rejects.toThrow('Unexpected committee key');
    testing.groupKeyHash=hash;
    release.mockRejectedValueOnce(Error('aggregator offline'));
    await expect(read(auth)).rejects.toThrow();
    await expect(client.prepare(plaintext,{...ctx,policyDigest:'sha256:'+'0'.repeat(64)},doc,2)).rejects.toThrow('Committee policy mismatch');
    const first=committeeRecord[0]!;
    try{committeeRecord[0]=first^1;await expect(read(auth)).rejects.toThrow('Unreviewed committee');}
    finally{committeeRecord[0]=first;}
  }
  const legacy=await authorize(doc,2);
  blob=artifact.ciphertext;
  expect(await client.read(blobIdFromInt('7'),addr(31),artifact,ctx,legacy.sessionKey,legacy.approvalTransaction)).toEqual(plaintext);
  blob=protectedBlob(artifact);
  const impostor=new Ed25519Keypair();
  await expect(client.authorizeRead(ctx,doc,2,addr(5),addr(6),'0',key.toSuiAddress(),
    async m=>(await impostor.signPersonalMessage(m)).signature)).rejects.toThrow();
  const releases=release.mock.calls.length;
  await expect(read(await authorize(doc,1))).rejects.toThrow('mismatch');
  await expect(read(await authorize(addr(32),2))).rejects.toThrow('mismatch');
  expect(release.mock.calls).toHaveLength(releases);
  for(const wrong of [{...pkg,originalId:addr(12)},{...pkg,version:3n},{...pkg,storageId:addr(13)}]){
    getPackage.mockResolvedValue({response:{package:wrong}});
    await expect(authorize(doc,2)).rejects.toThrow('lineage');
    await expect(client.prepare(plaintext,ctx,doc,2)).rejects.toThrow('lineage');
  }
});

it('rejects substituted profile configuration at the API and browser boundaries',async()=>{
  const {evidenceSealConfig}=await import('../src/sealConfig');
  vi.stubEnv('SUI_TESTNET_SEAL_PROFILE',committeeV1.version);
  vi.stubEnv('NEXT_PUBLIC_SUI_TESTNET_SEAL_PROFILE',committeeV1.version);
  for(const ids of [[addr(9)],[committeeV1.objectId,committeeV1.objectId],servers]){
    vi.stubEnv('SUI_TESTNET_SEAL_SERVER_IDS',ids.join(','));
    expect(evidenceSealConfig()).toBeUndefined();
    expect(()=>evidenceStorage(successor,ids,committeeV1.version)).toThrow();
  }
  vi.stubEnv('SUI_TESTNET_SEAL_SERVER_IDS',committeeV1.objectId);
  expect(evidenceSealConfig()).toEqual({profile:committeeV1.version,servers:[committeeV1.objectId]});
  expect(()=>evidenceStorage(successor,servers,'independent-v1')).toThrow();
});

it('binds the reviewed committee policy to its canonical text and the original threshold to historical policy',()=>{
  expect('sha256:'+createHash('sha256').update(committeeV1.evidencePolicy).digest('hex')).toBe(committeeV1.policyDigest);
  expect(matchesSealPolicy(committeeV1.version,committeeV1.policyDigest)).toBe(true);
  expect(matchesSealPolicy('independent-v1',committeeV1.policyDigest)).toBe(false);
  expect(matchesSealPolicy(committeeV1.version,'sha256:'+'0'.repeat(64))).toBe(false);
  expect(createHash('sha256').update(committeeRecord).digest('hex')).toBe(committeeV1.recordHash);
});
