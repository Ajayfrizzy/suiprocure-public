import {bcs} from '@mysten/sui/bcs';
import {committeeV1, independentServers, matchesSealPolicy, sealProfile, sealWriteVersion} from '@suiprocure/contracts';
import {protectedBlob,type EncryptedDraft} from './encryptedDraft';
import {SuiGrpcClient} from '@mysten/sui/grpc';
import {walrus,blobIdFromInt} from '@mysten/walrus';
import {Transaction} from '@mysten/sui/transactions';
import {EncryptedObject,SealClient,SessionKey} from '@mysten/seal';
import {encryptArtifact,decryptArtifact,associatedData,evidenceHash,decryptProtectedBlob,type ArtifactContext} from '@suiprocure/contracts';

const namespace='0x6d686696497ba48b2daca629fc21c6c57595dff48ee40849212e189eff35fcfd';
const genesis='69WiPg3DAQiwdxfncX6wYQ2siKwAe6L9BZthQea3JNMD';
function hex(bytes:Uint8Array){return Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');}
async function documentIdentity(document:string,version:number,context:ArtifactContext){
  if(!/^0x[0-9a-f]{64}$/.test(document)||!Number.isSafeInteger(version)||version<1)throw Error('Invalid document policy');
  const identity=new Uint8Array(72);
  identity.set(Uint8Array.from(document.slice(2).match(/../g)!,byte=>parseInt(byte,16)));
  new DataView(identity.buffer).setBigUint64(32,BigInt(version),true);
  identity.set(await associatedData(context),40);
  return identity;
}

// Key-server identities and operator independence must be established by trusted deployment configuration.
export function evidenceStorage(packageId:string,serverIds:readonly string[],profile='independent-v1'){
  const expected=process.env.NEXT_PUBLIC_SUI_TESTNET_SEAL_PROFILE??'independent-v1';
  if(!/^0x[0-9a-f]{64}$/.test(packageId)||profile!==expected)throw Error('Testnet evidence trust configuration unavailable');
  const writer=sealProfile(profile,serverIds);
  const client=new SuiGrpcClient({network:'testnet',baseUrl:'https://fullnode.testnet.sui.io:443'})
    .$extend(walrus());
  async function keyClient(selected:ReturnType<typeof sealProfile>){
    const committee=selected.version===committeeV1.version;
    if(committee){
      const {dynamicField}=await client.core.getDynamicField({parentId:committeeV1.objectId,name:{type:'u64',bcs:bcs.u64().serialize(2).toBytes()}});
      const hash=await crypto.subtle.digest('SHA-256',new Uint8Array(dynamicField.value.bcs));
      if(hex(new Uint8Array(hash))!==committeeV1.recordHash)throw Error('Unreviewed committee configuration');
    }
    const seal=new SealClient({suiClient:client,serverConfigs:selected.servers,verifyKeyServers:true,
      ...(committee?{fetch:async(input:RequestInfo|URL,init?:RequestInit)=>{
        const url=new URL(input instanceof Request?input.url:input.toString());
        if(url.href!==committeeV1.aggregatorUrl+'/v1/fetch_key')throw Error('Untrusted committee aggregator');
        return fetch(input,{...init,redirect:'error'});
      }}:{})});
    if(committee){
      const group=(await seal.getKeyServers()).get(committeeV1.objectId);
      if(group?.serverType!=='Committee'||group.url!==committeeV1.aggregatorUrl||
        hex(new Uint8Array(await crypto.subtle.digest('SHA-256',new Uint8Array(group.pk))))!==committeeV1.publicKeyHash)
        throw Error('Unexpected committee key');
    }
    return seal;
  }
  const approvals=new WeakMap<SessionKey,{transaction:Uint8Array;identity:string}>();
  async function confirmExecutable(){
    const chain=await client.core.getChainIdentifier();
    if(chain.chainIdentifier!==genesis)throw Error('Unexpected Testnet genesis');
    const {response}=await client.movePackageService.getPackage({
      packageId:namespace,selector:{oneofKind:'version',version:2n}
    });
    const pkg=response.package;
    if(!pkg||pkg.originalId!==namespace||pkg.storageId!==packageId||pkg.version!==2n||packageId===namespace)
      throw Error('Unverified evidence package lineage');
  }
  function envelopeProfile(envelope:Uint8Array,context:ArtifactContext,identity:string){
    const data=EncryptedObject.parse(envelope);
    const ids:string[]=data.services.map(([id]:[string,number])=>id);
    if(context.packageId!==packageId||data.packageId!==namespace||data.id!==identity)
      throw Error('Seal approval or encrypted identity mismatch');
    const reader=sealProfile(data.threshold===2?'independent-v1':profile,ids);
    if(!matchesSealPolicy(reader.version,context.policyDigest))throw Error('Committee policy mismatch');
    if(data.threshold!==reader.threshold)throw Error('Seal envelope threshold mismatch');
    return reader;
  }
  async function unwrap(envelope:Uint8Array,context:ArtifactContext,sessionKey:SessionKey,txBytes:Uint8Array){
    const approval=approvals.get(sessionKey);
    if(!approval||!approval.transaction.every((b,i)=>b===txBytes[i])||approval.transaction.length!==txBytes.length||
      !approval.identity.endsWith(hex(await associatedData(context))))throw Error('Seal approval or encrypted identity mismatch');
    const reader=envelopeProfile(envelope,context,approval.identity);
    return (await keyClient(reader)).decrypt({data:envelope,sessionKey,txBytes:approval.transaction,checkShareConsistency:true});
  }
  async function certification(blobId:string,objectId:string){
    const blob=await client.walrus.getBlobObject(objectId);
    const {epoch}=await client.walrus.stakingState();
    if(blob.id!==objectId||blobIdFromInt(blob.blob_id)!==blobId||blob.deletable)return {state:'MISMATCH'} as const;
    if(epoch>=blob.storage.end_epoch)return {state:'EXPIRED',epoch,endEpoch:blob.storage.end_epoch} as const;
    if(blob.certified_epoch===null||blob.certified_epoch>epoch||blob.storage.start_epoch>epoch)return {state:'PENDING_CERTIFICATION'} as const;
    return {state:'CERTIFIED',epoch,endEpoch:blob.storage.end_epoch,certifiedEpoch:blob.certified_epoch} as const;
  }
  async function verifyDraft(envelope:Uint8Array,context:ArtifactContext,document:string,version:number,policy:string){
    if(context.policyDigest!==policy)throw Error('Saved evidence policy mismatch');
    envelopeProfile(envelope,context,hex(await documentIdentity(document,version,context)));
  }
  return {
    certification,
    verifyDraft,
    async verifySavedDraft(saved:EncryptedDraft,document:string,version:number,policy:string){
      await verifyDraft(saved.artifact.envelope,saved.context,document,version,policy);
      if(await evidenceHash(saved.artifact.ciphertext)!==saved.artifact.ciphertextDigest)throw Error('Saved ciphertext integrity failed');
      const bytes=saved.portable?protectedBlob(saved.artifact):saved.artifact.ciphertext;
      const encoded=await client.walrus.writeBlobFlow({blob:bytes}).encode();
      if(encoded.blobId!==saved.encoded.blobId||encoded.rootHash!==saved.encoded.rootHash||
        encoded.unencodedSize!==saved.encoded.unencodedSize||encoded.unencodedSize!==bytes.byteLength)
        throw Error('Saved Walrus encoding mismatch');
      return {bytes,encoded};
    },
    async authorizeRead(context:ArtifactContext,document:string,version:number,agreement:string,organization:string,
      nonce:string,address:string,sign:(message:Uint8Array)=>Promise<string>,panel?:{caseId:string;trust:string;buyer:string;supplier:string}){
      if(context.packageId!==packageId)throw Error('Policy package mismatch');
      await confirmExecutable();
      const identity=await documentIdentity(document,version,context);
      const tx=new Transaction();
      if(panel)tx.moveCall({target:packageId+'::dispute::seal_approve_panel',arguments:[tx.pure.vector('u8',identity),
        tx.object(panel.caseId),tx.object(agreement),tx.object(panel.trust),tx.object(panel.buyer),tx.object(panel.supplier),
        tx.object(document),tx.pure.u64(version),tx.object.clock()]});
      else tx.moveCall({target:packageId+'::evidence::seal_approve',arguments:[tx.pure.vector('u8',identity),
        tx.object(document),tx.object(agreement),tx.object(organization),tx.pure.u64(nonce),tx.object.clock()]});
      const approvalTransaction=await tx.build({client,onlyTransactionKind:true});
      const sessionKey=await SessionKey.create({address,packageId:namespace,ttlMin:5,suiClient:client});
      await sessionKey.setPersonalMessageSignature(await sign(sessionKey.getPersonalMessage()));
      approvals.set(sessionKey,{transaction:approvalTransaction.slice(),identity:hex(identity)});
      return {sessionKey,approvalTransaction};
    },
    async uploadRegistered(ciphertext:Uint8Array,blobId:string,blobObjectId:string){
      const flow=client.walrus.writeBlobFlow({blob:ciphertext,resume:{step:'registered',blobId,blobObjectId,txDigest:''}});
      const encoded=await flow.encode();
      if(encoded.blobId!==blobId)throw Error('Encrypted draft differs from the registered blob');
      return flow.upload({deletable:false});
    },
    quote:(ciphertextBytes:number,epochs:number)=>client.walrus.storageCost(ciphertextBytes,epochs),
    async renewal(blobId:string,objectId:string,endEpoch:number){
      const observed=await certification(blobId,objectId);
      if(observed.state!=='CERTIFIED'||!Number.isSafeInteger(endEpoch)||endEpoch<=observed.endEpoch)throw Error('Renewal unavailable');
      return client.walrus.extendBlobTransaction({blobObjectId:objectId,endEpoch});
    },
    async prepare(bytes:Uint8Array,context:ArtifactContext,documentId:string,version:number,legacyFirstEncryption=false){
      if(!/^0x[0-9a-f]{64}$/.test(documentId)||!Number.isSafeInteger(version)||version<1)throw Error("Invalid evidence version");
      if(context.packageId!==packageId)throw Error('Policy namespace mismatch');
      await confirmExecutable();
      const versionProfile=sealWriteVersion(writer.version,context.policyDigest,legacyFirstEncryption);
      if(!versionProfile)throw Error('Committee policy mismatch');
      const encryptionProfile=versionProfile===writer.version?writer:sealProfile(versionProfile,independentServers);
      const id=hex(await documentIdentity(documentId,version,context));
      const artifact=await encryptArtifact(bytes,context,async key=>{
        const result=await (await keyClient(encryptionProfile)).encrypt({threshold:encryptionProfile.threshold,packageId:namespace,id,data:key});
        result.key.fill(0);
        return result.encryptedObject;
      });
      const flow=client.walrus.writeBlobFlow({blob:protectedBlob(artifact)});
      const encoded=await flow.encode();
      return {artifact,encoded,registration:(owner:string,epochs:number)=>flow.register({owner,epochs,deletable:false}),
        upload:(digest:string)=>flow.upload({digest}),certification:()=>flow.certify()};
    },
    async readPortable(blobId:string,objectId:string,context:ArtifactContext,digests:{plaintextDigest:string;ciphertextDigest:string;protectedBlobDigest:string},
      sessionKey:SessionKey,approvalTransaction:Uint8Array){
      if(context.packageId!==packageId||(await certification(blobId,objectId)).state!=='CERTIFIED')throw Error('Current storage certification required.');
      const blob=await client.walrus.readBlob({blobId});
      return decryptProtectedBlob(blob,context,digests,envelope=>unwrap(envelope,context,sessionKey,approvalTransaction));
    },
    async read(blobId:string,objectId:string,metadata:Omit<Awaited<ReturnType<typeof encryptArtifact>>,'ciphertext'>,context:ArtifactContext,
      sessionKey:SessionKey,approvalTransaction:Uint8Array){
      if(context.packageId!==packageId)throw Error('Policy namespace mismatch');
      if((await certification(blobId,objectId)).state!=='CERTIFIED')throw Error('Storage certification unavailable');
      const ciphertext=await client.walrus.readBlob({blobId});
      if(await evidenceHash(ciphertext)!==metadata.ciphertextDigest)throw Error('Retrieved artifact has changed');
      return decryptArtifact({...metadata,ciphertext:new Uint8Array(ciphertext)},context,envelope=>unwrap(envelope,context,sessionKey,approvalTransaction));
    }
  };
}
