ALTER TABLE "ProcurementRfq" ADD COLUMN "state" TEXT NOT NULL DEFAULT 'OPEN'
  CHECK ("state" IN ('OPEN','CLOSED','CANCELLED'));
ALTER TABLE "ProcurementRfq" ADD COLUMN "lines" JSONB;
UPDATE "ProcurementRfq" r SET "lines" = p."lines"
FROM "PurchaseRequest" p WHERE p."rfqId" = r."id";
UPDATE "ProcurementRfq" SET "lines" = jsonb_build_array(jsonb_build_object(
  'lineId','L1','specification',"specification",'quantity',"quantity"::text,'unit',"unit"))
WHERE "lines" IS NULL;
ALTER TABLE "ProcurementRfq" ALTER COLUMN "lines" SET NOT NULL;
