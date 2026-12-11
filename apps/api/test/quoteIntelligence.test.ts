import {expect,it} from 'vitest';
import {quoteIntelligence} from '../src/quoteIntelligence.js';
const quote={supplier:'fictional supplier',version:2,digest:'fictional digest',totalMist:'9007199254740993',expired:false};
it('compares exact totals and attributes both observations',()=>{
 const other={...quote,supplier:'second',totalMist:'9007199254740992',digest:'second digest'};
 const result=quoteIntelligence('rfq',[quote,other]);
 expect(result.spreadMist).toBe('1');
 expect(result.sources).toEqual([quote,other].map(({supplier,version,digest})=>({rfq:'rfq',supplier,version,digest})));
});
it('excludes expired quotes and identifies missing information',()=>{
 expect(quoteIntelligence('rfq',[quote,{...quote,expired:true}])).toMatchObject({kind:'MISSING_INFORMATION',sources:[{version:2}]});
});
