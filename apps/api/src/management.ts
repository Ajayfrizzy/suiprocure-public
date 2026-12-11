import { randomUUID } from 'node:crypto';
import { Transaction } from '@mysten/sui/transactions';
import type { OrganizationSnapshot } from './organization.js';

export type ManagementRequest = {action:string;generation:string;nonce?:string;wallet?:string;
  awardId?:string;role?:number;scope?:string;permissions?:string;limitMist?:string;expiresMs?:string};
const address = /^0x[0-9a-f]{64}$/;
function unsigned(value:unknown): value is string {
  return typeof value === 'string' && /^(0|[1-9][0-9]{0,19})$/.test(value) && BigInt(value)<2n**64n;
}
export async function prepareManagement(state:OrganizationSnapshot, signer:string, body:ManagementRequest) {
  if (!state.active || state.status !== 'finalized' || state.checkpoint !== state.observedHead ||
    state.generation !== body.generation) return {status:409,state:'AUTHORITY_CHANGED'};
  const tx = new Transaction();
  tx.setSender(signer);
  const org = tx.object(state.authorityId);
  const ratification=body.action==='authorize_ratification'||body.action==='revoke_ratification';
  const executable=ratification?process.env.SUI_TESTNET_APPROVED_V2_PACKAGE_ID:state.packageId;
  if(!executable||!address.test(executable))return {status:409,state:'RATIFICATION_SCOPE_UNAVAILABLE'};
  const target = executable+'::organization::';
  const operationId = randomUUID();
  tx.moveCall({target:target+'check_management_intent',arguments:[org,tx.pure.u64(state.generation),
    tx.pure.vector('u8',Buffer.from(operationId.replaceAll('-',''),'hex'))]});
  const grant = state.members.find(item => item.nonce === body.nonce);
  const owner = signer === state.controller;
  if (body.action === 'accept') {
    if (!grant || !unsigned(body.nonce) || grant.wallet !== signer || grant.status !== 'invited' ||
      grant.generation !== state.generation || grant.expiresAt <= Date.now()) return {status:403,state:'ACCESS_DENIED'};
    tx.moveCall({target:target+'accept',arguments:[org,tx.pure.u64(body.nonce),tx.object.clock()]});
  } else if (body.action === 'accept_rotation') {
    if (state.rotation !== signer) return {status:403,state:'ACCESS_DENIED'};
    tx.moveCall({target:target+'accept_rotation',arguments:[org]});
  } else {
    if (!owner) return {status:403,state:'ACCESS_DENIED'};
    if(ratification){
      if(!grant||!unsigned(body.nonce)||!body.awardId||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(body.awardId))
        return {status:409,state:'RATIFICATION_SCOPE_UNAVAILABLE'};
      const args=[org,tx.pure.u64(body.nonce),tx.pure.vector('u8',Buffer.from(body.awardId.replaceAll('-',''),'hex'))];
      if(body.action==='authorize_ratification'){
        if(!['BUYER_APPROVER','SUPPLIER_APPROVER'].includes(grant.role)||grant.scope!==state.authorityId||
          grant.generation!==state.generation||grant.status!=='accepted'||(BigInt(grant.permissions??0)&2n)!==2n||
          !unsigned(body.limitMist)||BigInt(body.limitMist)===0n||!unsigned(body.expiresMs)||
          BigInt(body.expiresMs)<=BigInt(Date.now())||BigInt(body.expiresMs)>BigInt(grant.expiresAt))return {status:409,state:'INVALID_LIMIT'};
        args.push(tx.pure.u64(body.limitMist),tx.pure.u64(body.expiresMs),tx.object.clock());
      }
      tx.moveCall({target:target+body.action,arguments:args});
    }else if (body.action === 'revoke' && grant && unsigned(body.nonce)) {
      tx.moveCall({target:target+'revoke',arguments:[org,tx.pure.u64(body.nonce)]});
    } else if (body.action === 'propose_rotation' && body.wallet && address.test(body.wallet) && body.wallet !== signer) {
      tx.moveCall({target:target+'propose_rotation',arguments:[org,tx.pure.address(body.wallet)]});
    } else if (body.action === 'invite' && body.wallet && address.test(body.wallet) &&
        body.scope && address.test(body.scope) && unsigned(body.permissions) && unsigned(body.limitMist) &&
        unsigned(body.expiresMs) && BigInt(body.expiresMs)>BigInt(Date.now()) && Number.isInteger(body.role) &&
        body.role! >= 1 && body.role! <= 8) {
      const bits = BigInt(body.permissions);
      const ceiling = body.role === 2 ? 7n : body.role === 3 ? 3n : 1n;
      if (!bits || (bits & ceiling)!==bits || ((bits & 4n)>0n)!==(BigInt(body.limitMist)>0n)) {
        return {status:400,state:'INVALID_SCOPE'};
      }
      tx.moveCall({target:target+'invite_bounded',arguments:[org,tx.pure.address(body.wallet),
        tx.pure.u8(body.role!),tx.pure.id(body.scope),tx.pure.u64(bits),tx.pure.u64(body.limitMist),
        tx.pure.u64(body.expiresMs),tx.object.clock()]});
    } else return {status:400,state:'INVALID_OPERATION'};
  }
  return {status:200,state:'AWAITING_SIGNATURE',operationId,wallet:signer,transaction:await tx.toJSON()};
}
