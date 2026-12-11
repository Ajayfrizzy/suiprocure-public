import {bcs} from '@mysten/sui/bcs';
import {SuiGraphQLClient} from '@mysten/sui/graphql';
import type {OrganizationSnapshot} from './organization.js';

const client=new SuiGraphQLClient({network:'testnet',url:'https://graphql.testnet.sui.io/graphql'});
const key=bcs.struct('RatificationKey',{nonce:bcs.u64(),award:bcs.vector(bcs.u8())});
const value=bcs.struct('RatificationLimit',{ceiling_mist:bcs.u64(),expires_ms:bcs.u64(),generation:bcs.u64()});
type Field={type:{repr:string};bcs:string};
export async function readRatificationLimit(snapshot:OrganizationSnapshot,nonce:string,award:string,provider=client){
  const pkg=process.env.SUI_TESTNET_APPROVED_V2_PACKAGE_ID;
  if(!pkg||!snapshot.active||snapshot.status!=='finalized'||snapshot.checkpoint!==snapshot.observedHead)throw Error('Unavailable');
  const name={type:pkg+'::organization::RatificationKey',bcs:key.serialize({nonce,award:Buffer.from(award.replaceAll('-',''),'hex')}).toBase64()};
  const response=await provider.query<{genesis:{digest:string};object:{address:string;dynamicField:null|{name:Field;value:Field}}}>({
    query:`query($id:SuiAddress!,$cp:UInt53!,$name:DynamicFieldName!){genesis:checkpoint(sequenceNumber:0){digest}
      object(address:$id,atCheckpoint:$cp){address dynamicField(name:$name){name{type{repr} bcs} value{... on MoveValue{type{repr} bcs}}}}}`,
    variables:{id:snapshot.authorityId,cp:Number(snapshot.checkpoint),name},signal:AbortSignal.timeout(5000)});
  const data=response.data;
  if(response.errors?.length||data?.genesis.digest!==process.env.SUI_TESTNET_GENESIS_DIGEST||data?.object?.address!==snapshot.authorityId)throw Error('Unverified limit');
  const field=data.object.dynamicField;
  if(field===null)return {state:'ABSENT',checkpoint:snapshot.checkpoint};
  if(field.name.type.repr!==name.type||field.name.bcs!==name.bcs||field.value.type.repr!==pkg+'::organization::RatificationLimit')throw Error('Wrong limit binding');
  const limit=value.fromBase64(field.value.bcs);
  if(value.serialize(limit).toBase64()!==field.value.bcs)throw Error('Invalid limit');
  const member=snapshot.members.find(m=>m.nonce===nonce);
  const active=member?.status==='accepted'&&member.generation===snapshot.generation&&member.expiresAt>Date.now()&&
    limit.generation===snapshot.generation&&BigInt(limit.expires_ms)>BigInt(Date.now());
  return {state:active?'ACTIVE':'INACTIVE',limitMist:limit.ceiling_mist,expiresMs:limit.expires_ms,checkpoint:snapshot.checkpoint};
}
