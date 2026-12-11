CREATE TABLE "DisputeOperation" (
  "id" UUID PRIMARY KEY REFERENCES "ManagementOperation"("id"),
  "award" UUID NOT NULL, "lot" UUID NOT NULL, "stage" TEXT NOT NULL,
  "agreement" TEXT NOT NULL, "escrow" TEXT NOT NULL, "caseId" TEXT,
  "intent" JSONB NOT NULL, "observation" JSONB, "checkpoint" BIGINT
);
CREATE INDEX "DisputeOperation_award_lot_checkpoint_idx" ON "DisputeOperation"("award","lot","checkpoint");
CREATE UNIQUE INDEX "DisputeOperation_confirmed_open" ON "DisputeOperation"("award","lot") WHERE "stage"='open' AND "checkpoint" IS NOT NULL;
