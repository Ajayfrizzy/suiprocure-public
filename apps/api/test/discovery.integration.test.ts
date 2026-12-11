import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { SuiGraphQLClient } from '@mysten/sui/graphql';
import {expect,it,vi} from 'vitest';
import {discoverOperation} from '../src/receipt.js';

it.skipIf(process.env.M1_LOGIN_TEST!=='1')('persists exact discovery windows, pages and horizon across client restart',async()=>{
  const url=new URL(process.env.DATABASE_URL!);
  if(url.hostname!=='127.0.0.1'||!/^\/suiprocure_m1_login_test_\d+$/.test(url.pathname))throw Error('Disposable database required');
  const now=Date.now();
  vi.spyOn(Date,'now').mockReturnValue(now);
  const db=new PrismaClient();
  const resumed=new PrismaClient();
  const id=randomUUID();
  const windows:number[][]=[];
  let count=25;
  let outage=false;
  const provider=new SuiGraphQLClient({network:'testnet',url:'https://fixture.invalid',fetch:async(_url,init)=>{
    if(outage)throw Error('Fixture unavailable');
    const {variables}=JSON.parse(String(init?.body));
    const genesis={digest:'fictional'};
    if(!variables?.filter)return Response.json({data:{genesis,checkpoint:{sequenceNumber:900}}});
    windows.push([variables.filter.afterCheckpoint,variables.filter.beforeCheckpoint]);
    return Response.json({data:{genesis,transactions:{nodes:Array.from({length:count},()=>({digest:'different',transactionBcs:'AA=='})),
      pageInfo:{hasNextPage:!variables.cursor,endCursor:variables.cursor?null:'page2'}}}});
  }});
  try {
    const op=await db.managementOperation.create({data:{id,organization:randomUUID(),authorityId:'fixture',wallet:'fixture',
      generation:'1',action:'test',transaction:'unused',state:'POSSIBLY_SUBMITTED',scanCheckpoint:10n,createdAt:new Date(now-86400000)}});
    const load=()=>resumed.managementOperation.findUniqueOrThrow({where:{id}});
    await discoverOperation(db,op,'fictional',provider);
    await db.$disconnect();
    const saved=await load();
    expect(saved).toMatchObject({scanCursor:'page2',scanCheckpoint:10n,scanEnd:266n});
    count=26;
    await expect(discoverOperation(resumed,saved,'fictional',provider)).rejects.toThrow('Incomplete');
    expect((await load()).scanCursor).toBe('page2');
    count=25;
    await discoverOperation(resumed,saved,'fictional',provider);
    expect((await load()).scanCheckpoint).toBe(266n);
    expect(windows).toEqual([[10,267],[10,267],[10,267]]);
    outage=true;
    await expect(discoverOperation(resumed,await load(),'fictional',provider)).rejects.toThrow();
    vi.spyOn(Date,'now').mockReturnValue(now+1);
    await discoverOperation(resumed,await load(),'fictional',provider);
    expect((await load()).state).toBe('UNRESOLVED');
  }finally{vi.restoreAllMocks();await db.$disconnect();await resumed.$disconnect();}
});
