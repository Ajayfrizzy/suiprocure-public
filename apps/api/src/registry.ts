import { SuiGraphQLClient } from '@mysten/sui/graphql';
import { bcs } from '@mysten/sui/bcs';
import type { OrganizationSnapshot } from './organization.js';

const address = /^0x[0-9a-f]{64}$/;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const table = bcs.struct('Table', {id:bcs.Address,size:bcs.u64()});
const recovery = bcs.struct('Recovery',{replacement:bcs.Address,proposer:bcs.Address,
  approval_deadline:bcs.u64(),execute_after:bcs.option(bcs.u64())});
export const authorityLayout = bcs.struct('Authority',{id:bcs.Address,registry_id:bcs.Address,
  owner:bcs.Address,rotation:bcs.option(bcs.Address),commitment:bcs.vector(bcs.u8()),
  generation:bcs.u64(),active:bcs.bool(),guardians:bcs.vector(bcs.Address),
  guardian_policy_digest:bcs.vector(bcs.u8()),cancellation_controller:bcs.Address,
  recovery:bcs.option(recovery),next_nonce:bcs.u64(),grants:table});
export const grantLayout = bcs.struct('Grant',{wallet:bcs.Address,role:bcs.u8(),scope:bcs.Address,
  permissions:bcs.u64(),remaining_mist:bcs.u64(),expires_ms:bcs.u64(),generation:bcs.u64(),accepted:bcs.bool()});
const roles = ['','ORG_ADMIN','BUYER_APPROVER','SUPPLIER_APPROVER','CARRIER_AGENT','RECEIVING_OFFICER',
  'INSPECTOR','ARBITRATOR','AUDITOR'];
function requireValid(condition: unknown): asserts condition {
  if (!condition) throw new Error('Unverified Sui registry state');
}
type Config = {packageId:string;registry:string;genesis:string;approvedV2?:string};
export function registryConfig(env:NodeJS.ProcessEnv):Config|undefined {
  if (!env.SUI_TESTNET_REGISTRY_ID && !env.SUI_TESTNET_GENESIS_DIGEST) return;
  const {SUI_TESTNET_PACKAGE_ID:packageId,SUI_TESTNET_REGISTRY_ID:registry,SUI_TESTNET_GENESIS_DIGEST:genesis}=env;
  requireValid(packageId && registry && genesis && address.test(packageId) && address.test(registry) &&
    packageId !== registry && /^[1-9A-HJ-NP-Za-km-z]{43,44}$/.test(genesis));
  const approvedV2=env.SUI_TESTNET_APPROVED_V2_PACKAGE_ID;
  if(approvedV2)requireValid(address.test(approvedV2) && approvedV2!==packageId && approvedV2!==registry &&
    genesis==='69WiPg3DAQiwdxfncX6wYQ2siKwAe6L9BZthQea3JNMD');
  return {packageId,registry,genesis,approvedV2};
}
const metadata = 'address version owner { __typename } asMoveObject { contents { type { repr } bcs } }';
type ObjectData = {address:string;version:number;owner:{__typename:string};
  asMoveObject:{contents:{type:{repr:string};bcs:string}}};
type Head = {checkpoint:{sequenceNumber:number;digest:string;timestamp:string};
  genesis:{digest:string};packageVersions:{nodes:{address:string;version:number}[]}};
export type VerifiedSnapshot = OrganizationSnapshot & {registry:string;version:number;checkpointDigest:string};
export function registryReader(config:Config, client = new SuiGraphQLClient({
  network:'testnet',url:'https://graphql.testnet.sui.io/graphql',
})) {
  async function query<T>(document:string,variables:Record<string,unknown>) {
    const reply = await client.query<T>({query:document,variables,signal:AbortSignal.timeout(5000)});
    requireValid(reply.data && !reply.errors?.length);
    return reply.data;
  }
  const headFields = 'checkpoint {sequenceNumber digest timestamp} genesis:checkpoint(sequenceNumber:0){digest} packageVersions(address:$pkg,last:1){nodes{address version}}';
  const bindingFields = metadata+' dynamicField(name:$name){name{type{repr} bcs} value{... on MoveValue{type{repr} bcs}}}';
  const grantFields = 'pageInfo{hasNextPage endCursor} nodes{name{type{repr} bcs} value{... on MoveValue{type{repr} bcs}}}';
  type Binding = {object:ObjectData & {dynamicField:{name:{type:{repr:string};bcs:string};value:{type:{repr:string};bcs:string}}}};
  type Page = {address:{dynamicFields:{pageInfo:{hasNextPage:boolean;endCursor:string|null};
    nodes:{name:{type:{repr:string};bcs:string};value:{type:{repr:string};bcs:string}}[]}}};
  type Packet = Head & {binding:Binding['object'];authority:ObjectData;table:{address:string}&Page['address']};
  function checkedHead(data:Head) {
    const checkpoint = data.checkpoint;
    const age = Date.now()-Date.parse(checkpoint.timestamp);
    requireValid(data.genesis.digest === config.genesis && age >= 0 && age <= 15000 &&
      Number.isSafeInteger(checkpoint.sequenceNumber) && checkpoint.sequenceNumber >= 0 &&
      /^[1-9A-HJ-NP-Za-km-z]{43,44}$/.test(checkpoint.digest) &&
      data.packageVersions.nodes.length === 1 && data.packageVersions.nodes[0]?.address === (config.approvedV2 ?? config.packageId) &&
      data.packageVersions.nodes[0]?.version === (config.approvedV2 ? 2 : 1));
    return checkpoint;
  }
  async function head() {
    return checkedHead(await query<Head>(`query($pkg:SuiAddress!){${headFields}}`,{pkg:config.packageId}));
  }
  async function read(organization:string, retry:boolean, packet?:Packet):Promise<VerifiedSnapshot> {
    requireValid(uuid.test(organization));
    const start = packet ? checkedHead(packet) : await head();
    const cp = start.sequenceNumber;
    const key = bcs.vector(bcs.u8()).serialize(Buffer.from(organization.replaceAll('-',''),'hex')).toBase64();
    const binding = packet ? {object:packet.binding} : await query<Binding>(
      `query($reg:SuiAddress!,$cp:UInt53!,$name:DynamicFieldName!){object(address:$reg,atCheckpoint:$cp){${bindingFields}}}`,
      {reg:config.registry,cp,name:{type:'vector<u8>',bcs:key}});
    function shared(object:ObjectData,id:string,type:string) {
      requireValid(object.address === id && object.owner.__typename === 'Shared' && Number.isSafeInteger(object.version) &&
        object.version > 0 && object.asMoveObject.contents.type.repr === config.packageId+'::organization::'+type);
    }
    shared(binding.object,config.registry,'Registry');
    requireValid(binding.object.dynamicField.name.type.repr === 'vector<u8>' && binding.object.dynamicField.name.bcs === key);
    const value = binding.object.dynamicField.value;
    requireValid(/^0x0*2::object::ID$/.test(value.type.repr) && Buffer.from(value.bcs,'base64').length === 32);
    const id = bcs.Address.fromBase64(value.bcs);
    const {object} = packet ? {object:packet.authority} : await query<{object:ObjectData}>(`query($id:SuiAddress!,$cp:UInt53!){
      object(address:$id,atCheckpoint:$cp){${metadata}}}`,{id,cp});
    shared(object,id,'Authority');
    const bytes = object.asMoveObject.contents.bcs;
    const state = authorityLayout.fromBase64(bytes);
    requireValid(authorityLayout.serialize(state).toBase64() === bytes && state.id === id &&
      state.registry_id === config.registry && BigInt(state.generation)>0n);
    const members:OrganizationSnapshot['members'] = [];
    const seen = new Set<string>();
    const cursors = new Set<string>();
    requireValid(BigInt(state.grants.size) <= 5000n);
    let pages = 0;
    let cursor:string|null = null;
    if (packet) {
      requireValid(packet.table.address === state.grants.id && !packet.table.dynamicFields.pageInfo.hasNextPage);
    }
    do {
      requireValid(++pages <= 100);
      const page:Page = packet ? {address:packet.table} : await query<Page>(`query($id:SuiAddress!,$cp:UInt53!,$cursor:String){
        address(address:$id,atCheckpoint:$cp){dynamicFields(first:50,after:$cursor){${grantFields}}}}`,{id:state.grants.id,cp,cursor});
      const fields = page.address.dynamicFields;
      requireValid(Array.isArray(fields.nodes) && fields.nodes.length <= 50);
      for (const field of fields.nodes) {
        requireValid(field.name.type.repr === 'u64' && field.value.type.repr === config.packageId+'::organization::Grant');
        const nonce = bcs.u64().fromBase64(field.name.bcs);
        const grant = grantLayout.fromBase64(field.value.bcs);
        requireValid(!seen.has(nonce) && BigInt(nonce)<BigInt(state.next_nonce) && roles[grant.role] &&
          grantLayout.serialize(grant).toBase64() === field.value.bcs && Number.isSafeInteger(Number(grant.expires_ms)));
        const bits = BigInt(grant.permissions);
        const ceiling = grant.role === 2 ? 7n : grant.role === 3 ? 3n : 1n;
        requireValid(bits > 0n && (bits & ceiling) === bits && ((bits & 4n) !== 0n || grant.remaining_mist === '0') &&
          BigInt(grant.generation) > 0n && BigInt(grant.generation) <= BigInt(state.generation) &&
          bcs.u64().serialize(nonce).toBase64() === field.name.bcs);
        seen.add(nonce);
        members.push({wallet:grant.wallet,role:roles[grant.role]!,scope:grant.scope,generation:grant.generation,
          expiresAt:Number(grant.expires_ms),status:grant.accepted?'accepted':'invited',nonce,
          permissions:grant.permissions,remainingMist:grant.remaining_mist});
      }
      requireValid(typeof fields.pageInfo.hasNextPage === 'boolean' && (!fields.pageInfo.hasNextPage ||
        (fields.nodes.length && fields.pageInfo.endCursor && fields.pageInfo.endCursor !== cursor)));
      cursor = fields.pageInfo.hasNextPage ? fields.pageInfo.endCursor : null;
      if (cursor) { requireValid(!cursors.has(cursor)); cursors.add(cursor); }
    } while(cursor);
    requireValid(BigInt(members.length) === BigInt(state.grants.size));
    const end = packet ? start : await head();
    if (retry && end.sequenceNumber > cp) {
      if (BigInt(state.grants.size) <= 50n) {
        // The discovered IDs are hints. Revalidate all bindings and rows from one latest-checkpoint response.
        const current = await query<Packet>(`query($pkg:SuiAddress!,$reg:SuiAddress!,$name:DynamicFieldName!,$authority:SuiAddress!,$table:SuiAddress!){
          ${headFields} binding:object(address:$reg){${bindingFields}} authority:object(address:$authority){${metadata}}
          table:address(address:$table){address dynamicFields(first:50){${grantFields}}}}`,
          {pkg:config.packageId,reg:config.registry,name:{type:'vector<u8>',bcs:key},authority:id,table:state.grants.id});
        if (current.binding && current.authority && current.table && !current.table.dynamicFields.pageInfo.hasNextPage) {
          requireValid(checkedHead(current).sequenceNumber >= end.sequenceNumber);
          return read(organization,false,current);
        }
      }
      return read(organization,false);
    }
    requireValid(end.sequenceNumber === cp && end.digest === start.digest);
    return {organization,registry:config.registry,packageId:config.packageId,network:'sui:testnet',authorityId:id,
      version:object.version,checkpointDigest:end.digest,generation:state.generation,checkpoint:String(cp),
      observedHead:String(cp),status:'finalized',active:state.active && state.recovery === null,controller:state.owner,rotation:state.rotation,members};
  }
  return (organization:string) => read(organization,true);
}
