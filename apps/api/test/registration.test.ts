import {it,expect} from 'vitest';
import {prepareRegistration,registrationTrust} from '../src/registration.js';
import {id,env,org,hex,expiresMs,client} from './fixtures/registration.js';
it.each(['request','registrar','verifier','complete'])('prepares the authorized %s stage',async action=>{
 const body={action,organization:org,requestId:action==='request'?undefined:id(6),guardians:[id(7),id(8),id(9)],
   people:[hex(1),hex(2),hex(3)],commitment:hex(4),guardianPolicy:hex(5),expiresMs};
 const actor=action==='registrar'?3:action==='verifier'?4:5;
 const plan=await prepareRegistration(body,id(actor),env,client(action));
 expect(plan.state).toBe('UNSIGNED');
 if(action!=='request')await expect(prepareRegistration(body,id(99),env,client(action))).rejects.toThrow();
});
it.each([{NODE_ENV:'production'},{SUIPROCURE_TRUST_DOMAIN:'production'},{SUI_TESTNET_GENESIS_DIGEST:'A'.repeat(44)},
 {SUI_TESTNET_VERIFIER:id(3)},{SUI_TESTNET_REGISTRAR:''}])('rejects unsafe trust configuration %j',override=>{
 expect(()=>registrationTrust({...env,...override})).toThrow();
});
