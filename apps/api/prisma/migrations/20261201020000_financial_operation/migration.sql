CREATE TABLE "FinancialOperation" (
"id" UUID PRIMARY KEY REFERENCES "ManagementOperation"("id"), "award" UUID NOT NULL REFERENCES "CommercialSelection"("awardId"),
"stage" TEXT NOT NULL,"agreement" TEXT NOT NULL,"buyerRecipient" TEXT NOT NULL,"supplierRecipient" TEXT NOT NULL,
"totals" TEXT[] NOT NULL,"principal" TEXT NOT NULL,"scheduleDigest" TEXT NOT NULL,"lot" UUID,"objectId" TEXT,
"paid" TEXT,"refunded" TEXT,"locked" TEXT,"checkpoint" BIGINT);
CREATE INDEX "FinancialOperation_award_stage_idx" ON "FinancialOperation" ("award","stage");
