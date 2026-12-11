import {describe,expect,it,vi} from 'vitest';
import {bcs} from '@mysten/sui/bcs';
import {SuiGraphQLClient} from '@mysten/sui/graphql';
import type {OrganizationSnapshot} from '../src/organization.js';
import {testnetGenesis} from '../src/registration.js';
import {arbitratorState,eligiblePerson,governanceTransaction} from '../src/arbitrator.js';

const address=(n:number)=>'0x'+n.toString(16).padStart(64,'0');
const person='31'.repeat(32),expires=String(Date.now()+86400000);
const table={id:address(10),size:'0'};
const state={pkg:address(1),trust:{id:address(2),registry:address(3),registrar:address(4),verifier:address(5),
  expires,people:table,members:table,declarations:table},checkpoint:10,member:null,
  request:{id:address(7),trust:address(2),wallet:address(6),person:Array.from(Buffer.from(person,'hex')),expires,reviewed:false}};
describe('arbitrator admission preparation',()=>{
  it('binds the requesting wallet and person commitment',()=>{
    expect(governanceTransaction('request',address(6),address(6),state,person,expires).getData().commands[0]?.MoveCall?.function).toBe('request');
    expect(()=>governanceTransaction('request',address(4),address(6),state,person,expires)).toThrow();
  });
  it('requires the registrar before verifier review',()=>{
    expect(governanceTransaction('attest',address(4),address(6),state,person,expires).getData().commands[0]?.MoveCall?.function).toBe('attest');
    expect(()=>governanceTransaction('attest',address(5),address(6),state,person,expires)).toThrow();
    expect(()=>governanceTransaction('countersign',address(5),address(6),state,person,expires)).toThrow();
  });
  it('pins the countersignature to the previously reviewed subject',()=>{
    const reviewed={...state,request:{...state.request,reviewed:true}};
    expect(governanceTransaction('countersign',address(5),address(6),reviewed,person,expires).getData().commands[0]?.MoveCall?.function).toBe('countersign');
    expect(()=>governanceTransaction('countersign',address(5),address(6),reviewed,'11'.repeat(32),expires)).toThrow();
    expect(()=>governanceTransaction('countersign',address(4),address(6),reviewed,person,expires)).toThrow();
  });
  it('restricts only an enrolled subject and denies self-restriction by an ordinary applicant',()=>{
    const admitted={...state,member:{status:0,person:state.request.person,expires}};
    for(const action of ['suspend','revoke'] as const){
      expect(governanceTransaction(action,address(4),address(6),admitted,person,expires).getData().commands[0]?.MoveCall?.function).toBe('restrict');
      expect(()=>governanceTransaction(action,address(6),address(6),admitted,person,expires)).toThrow();
      expect(()=>governanceTransaction(action,address(4),address(6),state,person,expires)).toThrow();
    }
  });
});

describe('nested arbitrator tables',()=>{
  const wallet=address(6);
  const party=(id:number):OrganizationSnapshot=>({
    organization:'demo',authorityId:address(id),controller:address(id),generation:'1',network:'sui:testnet',
    packageId:state.pkg,status:'finalized',active:true,checkpoint:'10',observedHead:'10',members:[],
  });
  const admitted={...state,member:{status:0,person:state.request.person,expires}};
  const provider=(respond:(query:string,v:Record<string,any>)=>object)=>new SuiGraphQLClient({
    network:'testnet',url:'https://synthetic.invalid',fetch:async(_,init)=>{
      const {query,variables}=JSON.parse(String(init?.body));
      return Response.json({data:respond(query,variables)});
    },
  });
  it('reads the admission at the member table owner and the requested checkpoint',async()=>{
    const bytes=bcs.vector(bcs.u8()),tableType=bcs.struct('Table',{id:bcs.Address,size:bcs.u64()});
    const trustType=bcs.struct('Trust',{id:bcs.Address,registry:bcs.Address,registrar:bcs.Address,verifier:bcs.Address,
      expires:bcs.u64(),people:tableType,members:tableType,declarations:tableType});
    const memberType=bcs.struct('Admission',{person:bytes,expires:bcs.u64(),status:bcs.u8()});
    const settings={SUI_TESTNET_ARBITRATOR_PACKAGE_ID:state.pkg,SUI_TESTNET_ARBITRATOR_TRUST_ID:state.trust.id,
      SUI_TESTNET_REGISTRY_ID:state.trust.registry,SUI_TESTNET_ARBITRATOR_REGISTRAR:state.trust.registrar,
      SUI_TESTNET_ARBITRATOR_VERIFIER:state.trust.verifier,SUI_TESTNET_GENESIS_DIGEST:testnetGenesis,SUIPROCURE_TRUST_DOMAIN:'synthetic-testnet'};
    for(const [key,value] of Object.entries(settings))vi.stubEnv(key,value);
    try{
      const client=provider((query,v)=>{
        if(!v?.id)return {genesis:{digest:testnetGenesis},checkpoint:{sequenceNumber:10,timestamp:new Date().toISOString()}};
        if(!v.name)return {trust:{address:state.trust.id,owner:{__typename:'Shared'},asMoveObject:{contents:{
          type:{repr:state.pkg+'::arbitrator::Trust'},bcs:trustType.serialize(state.trust).toBase64()}}}};
        expect(query).toContain('object:address(address:$id,atCheckpoint:$cp)');
        expect(v).toMatchObject({id:table.id,cp:10,name:{type:'address',bcs:bcs.Address.serialize(wallet).toBase64()}});
        return {object:{address:v.id,dynamicField:{name:{type:{repr:'address'},bcs:v.name.bcs},
          value:{type:{repr:state.pkg+'::arbitrator::Admission'},bcs:memberType.serialize(admitted.member).toBase64()}}}};
      });
      expect((await arbitratorState(wallet,undefined,client)).member).toEqual(admitted.member);
    }finally{vi.unstubAllEnvs();}
  });
  it.each(['clear','missing','wrong award key','wrong table','conflict'])('checks a %s declaration',async mode=>{
    const client=provider((query,v)=>{
      expect(query).toContain('object:address(address:$id,atCheckpoint:$cp)');
      expect(v).toMatchObject({id:state.trust.declarations.id,cp:10});
      return {object:{address:mode==='wrong table'?address(77):v.id,dynamicField:mode==='missing'?null:{
        name:{type:{repr:v.name.type},bcs:mode==='wrong award key'?'AA==':v.name.bcs},
        value:{type:{repr:'bool'},bcs:bcs.bool().serialize(mode==='conflict').toBase64()},
      }}};
    });
    const result=eligiblePerson(admitted,wallet,state.trust.id,new Uint8Array(16),party(7),party(8),client);
    if(mode==='clear')await expect(result).resolves.toBe(person);
    else await expect(result).rejects.toThrow('conflict clearance');
  });
});
