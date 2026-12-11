BEGIN;
ALTER TABLE "CommercialSelection" ADD COLUMN "awardId" UUID;
UPDATE "CommercialSelection" SET "awardId" = "rfqId";
ALTER TABLE "CommercialSelection" ALTER COLUMN "awardId" SET NOT NULL;
ALTER TABLE "CommercialSelection" DROP CONSTRAINT "CommercialSelection_pkey",
 ADD PRIMARY KEY ("awardId"), ADD UNIQUE ("rfqId","supplier","version");
COMMIT;
