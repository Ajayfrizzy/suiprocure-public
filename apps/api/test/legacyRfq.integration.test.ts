import {readFileSync} from 'node:fs';
import {PrismaClient} from '@prisma/client';
import {it,expect} from 'vitest';

it.skipIf(process.env.M2_DB_TEST!=='1')('backfills a populated legacy RFQ using the actual migration SQL',async()=>{
 const url=new URL(process.env.DATABASE_URL!);
 if(url.hostname!=='127.0.0.1'||!/^\/suiprocure_m2_test(?:_[0-9]+)?$/.test(url.pathname))throw Error('Dedicated DB required');
 const db=new PrismaClient();
 try{await db.$transaction(async tx=>{
  await tx.$executeRawUnsafe('CREATE TEMP TABLE "ProcurementRfq" ("id" uuid,"specification" text,"quantity" decimal(39,0),"unit" text) ON COMMIT DROP');
  await tx.$executeRawUnsafe('CREATE TEMP TABLE "PurchaseRequest" ("rfqId" uuid,"lines" jsonb) ON COMMIT DROP');
  await tx.$executeRaw`INSERT INTO "ProcurementRfq" VALUES ('00000000-0000-7000-8000-000000000001','Legacy coffee',9007199254740993,'EA')`;
  const sql=readFileSync(new URL('../prisma/migrations/20261128120000_rfq_lifecycle/migration.sql',import.meta.url),'utf8');
  for(const statement of sql.split(';').map(s=>s.trim()).filter(Boolean))await tx.$executeRawUnsafe(statement);
  expect(await tx.$queryRaw`SELECT "state","lines" FROM "ProcurementRfq"`).toEqual([{state:'OPEN',lines:[{lineId:'L1',specification:'Legacy coffee',quantity:'9007199254740993',unit:'EA'}]}]);
 });}finally{await db.$disconnect();}
});
