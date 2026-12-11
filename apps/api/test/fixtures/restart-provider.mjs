// Loaded only by the spawned API in the isolated restart test. All HTTP is simulated.
import { readFileSync } from 'node:fs';
globalThis.fetch = async (_url, options) => {
  const f=JSON.parse(readFileSync(process.env.M1_PROVIDER_FIXTURE,'utf8'));
  if(!f.available)throw new Error('Simulated outage');
  const {query,variables:v={}}=JSON.parse(options.body);
  let data;
  if(query.includes('transactions(first:25')) data={transactions:{nodes:[f.transaction],pageInfo:{hasNextPage:false,endCursor:null}}};
  else if(v.digest && f.agreementOutput)data={transaction:v.digest!==f.transaction.digest?null:{...f.transaction,effects:{status:'SUCCESS',checkpoint:{sequenceNumber:12},objectChanges:{nodes:[{outputState:f.agreementOutput}]}}}};
  else if(v.digest)data={transaction:{...f.transaction,effects:{status:'SUCCESS',checkpoint:{sequenceNumber:10},objectChanges:{nodes:[{outputState:{address:f.authority,version:3}}]}}}};
  else if(v.reg)data={object:{...f.registryObject,dynamicField:{name:{type:{repr:'vector<u8>'},bcs:v.name.bcs},value:{type:{repr:'0x2::object::ID'},bcs:f.binding}}}};
  else if(v.id===f.authority)data={object:f.authorityObject};
  else if(v.id)data={address:{dynamicFields:{nodes:[],pageInfo:{hasNextPage:false,endCursor:null}}}};
  else data={checkpoint:{sequenceNumber:10,timestamp:new Date(Date.now()-5).toISOString(),digest:'B'.repeat(44)},packageVersions:{nodes:[{address:f.pkg,version:1}]}};
  return Response.json({data:{...data,genesis:{digest:f.genesis??'A'.repeat(44)}}});
};
