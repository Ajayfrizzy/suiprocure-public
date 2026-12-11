import {SuiGraphQLClient} from '@mysten/sui/graphql';
import {bcs} from '@mysten/sui/bcs';
import {requestLayout,testnetGenesis} from '../../src/registration.js';
export const id=(n:number)=>'0x'+n.toString(16).padStart(64,'0');
export const env={SUIPROCURE_TRUST_DOMAIN:'synthetic-testnet',SUI_TESTNET_GENESIS_DIGEST:testnetGenesis,
  SUI_TESTNET_REGISTRY_ID:id(1),SUI_TESTNET_PACKAGE_ID:id(2),SUI_TESTNET_REGISTRAR:id(3),SUI_TESTNET_VERIFIER:id(4),
  SUI_TESTNET_ISSUER_VERSION:'1'};
export const org='00000000-0000-7000-8000-000000000231';
export const hex=(n:number)=>n.toString(16).padStart(64,'0');
export const expiresMs=String(Date.now()+600000);
export function client(stage:string){
  const object=(n:number,name:string,encoded:string)=>({address:id(n),owner:{__typename:'Shared'},asMoveObject:{
    contents:{type:{repr:id(2)+'::organization::'+name},bcs:encoded}}});
  const policy=bcs.struct('Issuers',{registrar:bcs.Address,verifier:bcs.Address,expires_ms:bcs.u64(),version:bcs.u64()});
  const request=requestLayout.serialize({id:id(6),registry:id(1),network:Buffer.from('sui:testnet:4c78adac:synthetic'),
    version:'1',nonce:Buffer.alloc(32),expires_ms:expiresMs,organization:Buffer.from(org.replaceAll('-',''),'hex'),controller:id(5),
    commitment:Buffer.alloc(32),guardians:[id(7),id(8),id(9)],people:[1,2,3].map(n=>Buffer.from(hex(n),'hex')),
    guardian_policy_digest:Buffer.alloc(32),registrar_signed:stage!=='registrar',verifier_signed:stage==='complete'}).toBase64();
  return new SuiGraphQLClient({network:'testnet',url:'https://fixture.invalid',fetch:async(_,init)=>{
    const {variables}=JSON.parse(String(init?.body));
    return Response.json({data:variables.p?{genesis:{digest:testnetGenesis},checkpoint:{sequenceNumber:20,timestamp:new Date().toISOString()},
      packageVersions:{nodes:[{address:id(2),version:1}]}}:{registry:{...object(1,'Registry',''),dynamicField:{value:{
      type:{repr:id(2)+'::organization::Issuers'},bcs:policy.serialize({registrar:id(3),verifier:id(4),expires_ms:expiresMs,version:'1'}).toBase64()}}},
      request:object(6,'DevelopmentRequest',request)}});
  }});
}
