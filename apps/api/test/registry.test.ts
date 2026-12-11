import { SuiGraphQLClient } from '@mysten/sui/graphql';
import { bcs } from '@mysten/sui/bcs';
import { describe,expect,it,vi } from 'vitest';
import { registryReader,authorityLayout,grantLayout,registryConfig } from '../src/registry.js';

const id = (n:number) => '0x'+n.toString(16).padStart(64,'0');
const org = '00000000-0000-7000-8000-000000000001';
const config = {packageId:id(11),registry:id(22),genesis:'A'.repeat(44)};
function fixture(fault?:string, approvedV2?:string) {
  const state = authorityLayout.serialize({id:id(33),registry_id:id(22),owner:id(44),rotation:null,
    commitment:new Uint8Array(32),generation:'1',active:true,guardians:[id(5),id(6),id(7)],
    guardian_policy_digest:new Uint8Array(32),cancellation_controller:id(44),recovery:null,
    next_nonce:fault==='capacity'?'5000':'4',grants:{id:id(9),size:fault==='capacity'?'5000':fault==='overCapacity'?'5001':fault==='count'?'3':'2'}}).toBase64();
  function object(address:string,type:string,bytes:string) {
    return {address,version:3,owner:{__typename:'Shared'},asMoveObject:{
      contents:{type:{repr:config.packageId+'::organization::'+type},bcs:bytes}}};
  }
  let reads = 0;
  const client = new SuiGraphQLClient({network:'testnet',url:'https://fixture.invalid',fetch:async (_url,init) => {
    const {variables} = JSON.parse(String(init?.body));
    let data:unknown;
    if (fault==='outage') throw new Error('Synthetic outage');
    if (variables.table && fault?.startsWith('atomic')) {
      const rows=[0,2].map(n=>({
        name:{type:{repr:'u64'},bcs:bcs.u64().serialize(n).toBase64()},
        value:{type:{repr:config.packageId+'::organization::Grant'},bcs:grantLayout.serialize({
          wallet:id(20+n),role:2,scope:id(33),permissions:'3',remaining_mist:'0',expires_ms:'1893456000000',
          generation:'1',accepted:false,
        }).toBase64()},
      }));
      data={genesis:{digest:config.genesis},checkpoint:{sequenceNumber:102,digest:'C'.repeat(44),timestamp:new Date().toISOString()},
        packageVersions:{nodes:[{address:config.packageId,version:1}]},
        binding:{...object(config.registry,'Registry',''),dynamicField:{name:{type:{repr:'vector<u8>'},bcs:variables.name.bcs},
          value:{type:{repr:'0x2::object::ID'},bcs:bcs.Address.serialize(id(fault==='atomic-binding'?34:33)).toBase64()}}},
        authority:object(id(33),'Authority',state),
        table:{address:id(fault==='atomic-table'?19:9),dynamicFields:{nodes:rows,pageInfo:{hasNextPage:false,endCursor:null}}},
      };
      return Response.json({data});
    }
    if (variables.pkg) data = {genesis:{digest:config.genesis},checkpoint:{sequenceNumber:fault==='continuous'?100+(++reads):100+((fault==='advance'||fault?.startsWith('atomic')) && ++reads>1?1:0),
      timestamp:new Date(Date.now()-(fault==='age15'?15000:fault==='ageOver'?15001:fault==='stale'?30000:100)).toISOString(),digest:'B'.repeat(44)},
      packageVersions:{nodes:[{address:fault==='upgrade'||fault==='v2'?id(99):config.packageId,version:fault==='v2'?2:1}]}};
    else if (variables.reg) data = {object:{...object(fault==='registry'?id(99):config.registry,'Registry',''),
      dynamicField:{name:{type:{repr:'vector<u8>'},bcs:fault==='uuid'?'AA==':variables.name.bcs},
        value:{type:{repr:'0x2::object::ID'},bcs:bcs.Address.serialize(id(33)).toBase64()}}}};
    else if (variables.id===id(33)) data = {object:object(id(33),fault==='type'?'Impostor':'Authority',fault==='bytes'?'AA==':state)};
    else {
      const second = variables.cursor === 'next';
      const role = second ? 8 : 2;
      const nonce = second && fault !== 'duplicate' ? 2 : 0;
      const cp = fault==='continuous' ? 100+reads : fault==='advance' && reads>=3 ? 101 : 100;
      expect(variables.cp).toBe(cp);
      if (fault==='partial') return Response.json({errors:[{message:'Pruned'}],data:{address:null}});
      const bytes = grantLayout.serialize({wallet:id(second?80:20),role,scope:id(second?33:90),
        permissions:second?(fault==='ceiling'?'4':'1'):'4',remaining_mist:second?'0':'123',
        expires_ms:'1893456000000',generation:'1',accepted:true}).toBase64();
      if(fault==='capacity'){
        const start=Number(variables.cursor ?? 0);
        const nodes=Array.from({length:50},(_,i)=>({name:{type:{repr:'u64'},bcs:bcs.u64().serialize(start+i).toBase64()},
          value:{type:{repr:config.packageId+'::organization::Grant'},bcs:bytes}}));
        return Response.json({data:{address:{dynamicFields:{nodes,pageInfo:{hasNextPage:start<4950,endCursor:String(start+50)}}}}});
      }
      data = {address:{dynamicFields:{nodes:[{name:{type:{repr:'u64'},bcs:bcs.u64().serialize(nonce).toBase64()},
        value:{type:{repr:config.packageId+'::organization::'+(fault==='grantType'?'Unknown':'Grant')},bcs:bytes}}],
        pageInfo:{endCursor:second?null:'next',hasNextPage:!second}}}};
    }
    return Response.json({data});
  }});
  return registryReader({...config,approvedV2},client);
}
describe('synthetic registry through official SDK transport',()=>{
  it('binds UUID and shared authority at one checkpoint',async()=>{
    expect(await fixture()(org)).toMatchObject({authorityId:id(33),checkpoint:'100',controller:id(44)});
  });
  it.each(['registry','upgrade','uuid','type','bytes','stale','outage','count','duplicate','ceiling','grantType','partial','overCapacity','continuous'])('denies %s',async fault=>{
    await expect(fixture(fault)(org)).rejects.toThrow();
  });
  it('requires the configured successor address and exact package version',async()=>{
    expect((await fixture('v2',id(99))(org)).controller).toBe(id(44));
    await expect(fixture('v2')(org)).rejects.toThrow();
    await expect(fixture('v2',id(98))(org)).rejects.toThrow();
    await expect(fixture('upgrade',id(99))(org)).rejects.toThrow();
  });
  it('restarts at the advanced checkpoint and decodes the complete grant table',async()=>{
    const snapshot = await fixture('advance')(org);
    expect(snapshot.checkpoint).toBe('101');
    expect(snapshot.members).toMatchObject([{nonce:'0',role:'BUYER_APPROVER',remainingMist:'123',scope:id(90)},
      {nonce:'2',role:'AUDITOR',scope:id(33)}]);
  });
  it('uses the complete latest grant set when the checkpoint advances',async()=>{
    const current=await fixture('atomic')(org);
    expect(current.checkpoint).toBe('102');
    expect(current.members.map(m=>m.status)).toEqual(['invited','invited']);
  });
  it.each(['atomic-binding','atomic-table'])('rejects a substituted owner in %s',async fault=>{
    await expect(fixture(fault)(org)).rejects.toThrow();
  });
  it('accepts exactly 100 pages containing 5000 grants',async()=>{
    expect((await fixture('capacity')(org)).members).toHaveLength(5000);
  });
  it('accepts 15000ms and rejects 15001ms',async()=>{
    vi.spyOn(Date,'now').mockReturnValue(1800000000000);
    try {
      expect((await fixture('age15')(org)).status).toBe('finalized');
      await expect(fixture('ageOver')(org)).rejects.toThrow();
    }finally{vi.restoreAllMocks();}
  });
  it('rejects incomplete activation',()=>expect(()=>registryConfig({SUI_TESTNET_REGISTRY_ID:id(22)})).toThrow());
});
