CREATE TABLE "AmendmentOperation" ("id" UUID PRIMARY KEY REFERENCES "ManagementOperation"("id"),
 "award" UUID NOT NULL REFERENCES "CommercialSelection"("awardId"),"stage" TEXT NOT NULL,"version" INTEGER NOT NULL,
 "commitment" TEXT NOT NULL,"terms" JSONB NOT NULL,"proposal" TEXT,"checkpoint" BIGINT,"balances" JSONB);
CREATE INDEX "AmendmentOperation_award_version_idx" ON "AmendmentOperation"("award","version");
CREATE UNIQUE INDEX "amendment_activation_once" ON "AmendmentOperation"("award","version") WHERE "checkpoint" IS NOT NULL AND "stage"='activate';
ALTER TABLE "ShipmentPlan" ADD COLUMN "scheduleVersion" INTEGER NOT NULL DEFAULT 1;
