import {expect,it} from 'vitest';
import {Transaction,TransactionDataBuilder} from '@mysten/sui/transactions';
import {matchesTransaction} from '../src/receipt.js';
import {organizationView, type OrganizationSnapshot} from '../src/organization.js';
import {prepareManagement} from '../src/management.js';

const address=(n:number)=>'0x'+n.toString(16).padStart(64,'0');
const state:OrganizationSnapshot={organization:'00000000-0000-7000-8000-000000000001',packageId:address(5),
  network:'sui:testnet',authorityId:address(6),generation:'2',checkpoint:'8',observedHead:'8',status:'finalized',
  active:true,controller:address(7),rotation:address(8),members:[{wallet:address(9),scope:address(6),nonce:'1',
    expiresAt:Date.now()+60000,role:'AUDITOR',generation:'2',status:'invited'}]};
it('shows only an addressed invitation or rotation and refuses unrelated wallets',async()=>{
  for(const n of [8,9]) {
    const wallet=address(n);
    const view=organizationView(state,state.organization,wallet,state.packageId,Date.now());
    expect(view.body.state).toBe('ACTION_AVAILABLE');
    expect(view.body).not.toHaveProperty('members');
    expect((await prepareManagement(state,wallet,{action:n===8?'accept_rotation':'accept',nonce:'1',generation:'2'})).status).toBe(200);
  }
  expect(organizationView(state,state.organization,address(10),state.packageId,Date.now()).status).toBe(403);
});
it('matches a resolved transaction and rejects another prepared operation with identical business parameters',async()=>{
  const prepare=()=>prepareManagement(state,address(8),{action:'accept_rotation',generation:'2'});
  const prepared=(await prepare()).transaction!;
  const data=Transaction.from(prepared).getData();
  for (const [i,item] of data.inputs.entries()) {
    if (item.UnresolvedObject) data.inputs[i]={Object:{SharedObject:{objectId:item.UnresolvedObject.objectId,
      initialSharedVersion:'1',mutable:true},$kind:'SharedObject'},$kind:'Object'};
  }
  const tx=Transaction.from(JSON.stringify(data));
  tx.setGasBudget(10000);tx.setGasPrice(1);
  tx.setGasPayment([{objectId:address(12),version:'1',digest:'11111111111111111111111111111111'}]);
  const bytes=await tx.build();
  const digest=TransactionDataBuilder.getDigestFromBytes(bytes);
  expect(matchesTransaction(prepared,Buffer.from(bytes).toString('base64'),digest)).toBe(true);
  expect(matchesTransaction((await prepare()).transaction!,Buffer.from(bytes).toString('base64'),digest)).toBe(false);
});

it('denies unrelated invitation and rotation acceptance and a stale reviewed generation',async()=>{
  for(const action of ['accept','accept_rotation']){
    expect((await prepareManagement(state,address(10),{action,nonce:'1',generation:'2'})).status).toBe(403);
    expect((await prepareManagement(state,address(9),{action,nonce:'1',generation:'1'})).status).toBe(409);
  }
});

it('binds an unresolved Walrus input to the registered owned blob during certification',async()=>{
  const tx=new Transaction();
  tx.setSender(address(1));
  tx.moveCall({target:address(2)+'::blob::certify',arguments:[tx.object(address(3))]});
  const prepared=await tx.toJSON();
  const data=tx.getData();
  const owned={objectId:address(3),version:'7',digest:'11111111111111111111111111111111'};
  data.inputs[0]={Object:{ImmOrOwnedObject:owned,$kind:'ImmOrOwnedObject'},$kind:'Object'};
  const built=Transaction.from(JSON.stringify(data));
  built.setGasBudget(10000);built.setGasPrice(1);built.setGasPayment([{...owned,objectId:address(9)}]);
  const bytes=await built.build(),b64=Buffer.from(bytes).toString('base64'),digest=TransactionDataBuilder.getDigestFromBytes(bytes);
  expect(matchesTransaction(prepared,b64,digest)).toBe(false);
  expect(matchesTransaction(prepared,b64,digest,address(4))).toBe(false);
  expect(matchesTransaction(prepared,b64,digest,address(3))).toBe(true);
});
