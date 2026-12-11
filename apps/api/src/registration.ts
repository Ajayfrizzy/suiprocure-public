import {syntheticGovernanceAllowed} from './hostedRealm.js';
import {randomBytes,randomUUID} from 'node:crypto';
import {bcs} from '@mysten/sui/bcs';
import {Transaction} from '@mysten/sui/transactions';
import {SuiGraphQLClient} from '@mysten/sui/graphql';
import {registryConfig} from './registry.js';

export const testnetGenesis='69WiPg3DAQiwdxfncX6wYQ2siKwAe6L9BZthQea3JNMD';
const addr=/^0x[0-9a-f]{64}$/;
const hash=/^[0-9a-f]{64}$/;
export function registrationTrust(env:NodeJS.ProcessEnv) {
  const chain=registryConfig(env);
  const registrar=env.SUI_TESTNET_REGISTRAR, verifier=env.SUI_TESTNET_VERIFIER, version=env.SUI_TESTNET_ISSUER_VERSION;
  if(!chain || env.SUIPROCURE_TRUST_DOMAIN!=='synthetic-testnet' || !syntheticGovernanceAllowed(env) ||
     chain.genesis!==testnetGenesis || !registrar || !verifier || !addr.test(registrar) ||
     !addr.test(verifier) || registrar===verifier || !version || !/^[1-9][0-9]*$/.test(version)) {
    throw new Error('Synthetic registration trust unavailable');
  }
  return {...chain,registrar,verifier,version};
}
const bytes=bcs.vector(bcs.u8());
const issuerLayout=bcs.struct('Issuers',{registrar:bcs.Address,verifier:bcs.Address,expires_ms:bcs.u64(),version:bcs.u64()});
export const requestLayout=bcs.struct('DevelopmentRequest',{id:bcs.Address,registry:bcs.Address,network:bytes,
  version:bcs.u64(),nonce:bytes,expires_ms:bcs.u64(),organization:bytes,controller:bcs.Address,commitment:bytes,
  guardians:bcs.vector(bcs.Address),people:bcs.vector(bytes),guardian_policy_digest:bytes,
  registrar_signed:bcs.bool(),verifier_signed:bcs.bool()});
export type RegistrationInput={action:string;organization:string;requestId?:string;guardians?:string[];people?:string[];
  commitment?:string;guardianPolicy?:string;expiresMs?:string};
const moveObject='address owner{__typename} asMoveObject{contents{type{repr} bcs}}';
type Obj={address:string;owner:{__typename:string};asMoveObject:{contents:{type:{repr:string};bcs:string}}};
export async function prepareRegistration(body:RegistrationInput,wallet:string,env=process.env,
  client=new SuiGraphQLClient({network:'testnet',url:'https://graphql.testnet.sui.io/graphql'})) {
  const config=registrationTrust(env);
  const prefix=config.packageId+'::organization::';
  const targetPrefix=(config.approvedV2??config.packageId)+'::organization::';
  const head=await client.query<{genesis:{digest:string};checkpoint:{sequenceNumber:number;timestamp:string};packageVersions:{nodes:{address:string;version:number}[]}}>({
    query:'query($p:SuiAddress!){genesis:checkpoint(sequenceNumber:0){digest} checkpoint{sequenceNumber timestamp} packageVersions(address:$p,last:1){nodes{address version}}}',
    variables:{p:config.packageId},signal:AbortSignal.timeout(5000)});
  const cp=head.data?.checkpoint;
  if(head.errors?.length || !cp || !Number.isSafeInteger(cp.sequenceNumber) || head.data?.genesis.digest!==config.genesis ||
    !(Date.now()-Date.parse(cp.timestamp)>=0 && Date.now()-Date.parse(cp.timestamp)<=15000) ||
    head.data.packageVersions.nodes.length!==1 || head.data.packageVersions.nodes[0]?.address!==(config.approvedV2??config.packageId) || head.data.packageVersions.nodes[0]?.version!==(config.approvedV2?2:1))
    throw new Error('Unverified registry checkpoint');
  const requestId=body.requestId;
  if(body.action!=='request' && (!requestId || !addr.test(requestId)))throw new Error('Invalid request identifier');
  const query=await client.query<{registry:Obj & {dynamicField:{value:{type:{repr:string};bcs:string}}};request?:Obj}>({
    query:`query($r:SuiAddress!,$cp:UInt53!,$key:DynamicFieldName!${requestId?',$id:SuiAddress!':''}){
      registry:object(address:$r,atCheckpoint:$cp){${moveObject} dynamicField(name:$key){value{... on MoveValue{type{repr} bcs}}}}
      ${requestId?'request:object(address:$id,atCheckpoint:$cp){'+moveObject+'}':''}}`,
    variables:{r:config.registry,cp:cp.sequenceNumber,key:{type:prefix+'DevelopmentPolicyKey',bcs:'AA=='},...(requestId?{id:requestId}:{})},
    signal:AbortSignal.timeout(5000)});
  const registry=query.data?.registry;
  if(query.errors?.length || !registry || registry.address!==config.registry || registry.owner.__typename!=='Shared' ||
    registry.asMoveObject.contents.type.repr!==prefix+'Registry' || registry.dynamicField.value.type.repr!==prefix+'Issuers')
    throw new Error('Unverified issuer policy');
  const policy=issuerLayout.fromBase64(registry.dynamicField.value.bcs);
  if(policy.version!==config.version || policy.registrar!==config.registrar || policy.verifier!==config.verifier ||
    BigInt(policy.expires_ms)<=BigInt(Date.now()))throw new Error('Inactive issuer policy');
  const tx=new Transaction();tx.setSender(wallet);
  const org=Buffer.from(body.organization.replaceAll('-',''),'hex');
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(body.organization))throw new Error('Invalid organization');
  let review:unknown;
  if(body.action==='request'){
    const {guardians,people,commitment,guardianPolicy,expiresMs}=body;
    if(!guardians || guardians.length!==3 || !guardians.every(x=>addr.test(x)&&BigInt(x)!==0n) || new Set(guardians).size!==3 ||
      !people || people.length!==3 || !people.every(x=>hash.test(x)) || new Set(people).size!==3 ||
      !commitment || !hash.test(commitment) || !guardianPolicy || !hash.test(guardianPolicy) ||
      !expiresMs || !/^\d+$/.test(expiresMs) || BigInt(expiresMs)<=BigInt(Date.now()) || BigInt(expiresMs)>BigInt(policy.expires_ms))
      throw new Error('Invalid synthetic roster or expiry');
    tx.moveCall({target:targetPrefix+'request_development_registration',arguments:[tx.object(config.registry),tx.pure.vector('u8',org),
      tx.pure.vector('u8',Buffer.from(commitment,'hex')),tx.pure.vector('address',guardians),
      tx.pure.vector('vector<u8>',people.map(x=>[...Buffer.from(x,'hex')])),tx.pure.vector('u8',Buffer.from(guardianPolicy,'hex')),
      tx.pure.vector('u8',randomBytes(32)),tx.pure.u64(expiresMs),tx.object.clock()]});
    review={guardians,people,commitment,guardianPolicy,expiresMs};
  }else{
    const object=query.data?.request;
    if(!object || object.address!==requestId || object.owner.__typename!=='Shared' ||
      object.asMoveObject.contents.type.repr!==prefix+'DevelopmentRequest')throw new Error('Unverified request');
    const r=requestLayout.fromBase64(object.asMoveObject.contents.bcs);
    if(r.id!==requestId || r.registry!==config.registry || r.version!==config.version || BigInt(r.expires_ms)<=BigInt(Date.now()) ||
      !org.equals(Buffer.from(r.organization)) || Buffer.from(r.network).toString()!=='sui:testnet:4c78adac:synthetic' ||
      r.guardians.length!==3 || new Set(r.guardians).size!==3 || r.people.length!==3 || r.people.some(p=>p.length!==32) ||
      new Set(r.people.map(p=>Buffer.from(p).toString('hex'))).size!==3)throw new Error('Invalid request binding');
    const target=body.action==='registrar' && wallet===policy.registrar && !r.registrar_signed?'attest_registrar':
      body.action==='verifier' && wallet===policy.verifier && r.registrar_signed && !r.verifier_signed?'attest_verifier':
      body.action==='complete' && wallet===r.controller && r.registrar_signed && r.verifier_signed?'complete_development_registration':null;
    if(!target)throw new Error('Signer or stage rejected');
    tx.moveCall({target:targetPrefix+target,arguments:[tx.object(config.registry),tx.object(requestId!),tx.object.clock()]});
    review={controller:r.controller,guardians:r.guardians,people:r.people.map(p=>Buffer.from(p).toString('hex')),
      commitment:Buffer.from(r.commitment).toString('hex'),guardianPolicy:Buffer.from(r.guardian_policy_digest).toString('hex'),expiresMs:r.expires_ms};
  }
  return {id:randomUUID(),organization:body.organization,wallet,authorityId:requestId??config.registry,
    generation:policy.version,action:'registration_'+body.action,transaction:await tx.toJSON(),scanCheckpoint:BigInt(cp.sequenceNumber),
    state:'UNSIGNED',review};
}
