ALTER TABLE "ManagementOperation" ADD COLUMN "rfqId" UUID, ADD COLUMN "manifestDigest" TEXT;
CREATE INDEX "ManagementOperation_rfqId_manifestDigest_idx" ON "ManagementOperation"("rfqId","manifestDigest");
