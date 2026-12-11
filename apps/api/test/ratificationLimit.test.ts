import {it,expect,vi} from 'vitest';
import {Transaction} from '@mysten/sui/transactions';
import {prepareManagement} from '../src/management.js';
import type {OrganizationSnapshot} from '../src/organization.js';
it('prepares an award-specific controller permission and refuses an excessive expiry or ordinary signer',async()=>{
 const addr=(n:number)=>'0x'+String(n).padStart(64,'0');
 vi.stubEnv('SUI_TESTNET_APPROVED_V2_PACKAGE_ID',addr(2));
 try{
  const now=Date.now();
  const state:OrganizationSnapshot={organization:'org',packageId:addr(1),network:'sui:testnet',authorityId:addr(3),generation:'2',
   checkpoint:'12',observedHead:'12',status:'finalized',active:true,controller:addr(4),members:[{nonce:'3',role:'SUPPLIER_APPROVER',
   wallet:addr(5),scope:addr(3),generation:'2',status:'accepted',expiresAt:now+60000,permissions:'2'}]};
  const input={generation:'2',awardId:'00000000-0000-7000-8000-000000000002',action:'authorize_ratification',nonce:'3',limitMist:'123',expiresMs:String(now+30000)};
  const result=await prepareManagement(state,state.controller,input);
  expect(Transaction.from(result.transaction!).getData().commands.map(c=>c.MoveCall?.package)).toEqual([addr(2),addr(2)]);
  expect(Transaction.from(result.transaction!).getData().commands.map(c=>c.MoveCall?.function)).toEqual(['check_management_intent','authorize_ratification']);
  expect((await prepareManagement(state,state.controller,{...input,expiresMs:String(now+60001)})).transaction).toBeUndefined();
  expect((await prepareManagement(state,addr(5),input)).status).toBe(403);
  const revoke=await prepareManagement(state,state.controller,{...input,action:'revoke_ratification'});
  expect(Transaction.from(revoke.transaction!).getData().commands.map(c=>c.MoveCall?.package)).toEqual([addr(2),addr(2)]);
  expect(Transaction.from(revoke.transaction!).getData().commands[1]?.MoveCall?.function).toBe('revoke_ratification');
 }finally{vi.unstubAllEnvs();}
});
