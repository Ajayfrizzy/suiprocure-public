CREATE TABLE "DeliveryOperation" (
"id" UUID PRIMARY KEY REFERENCES "ManagementOperation"("id"), "awardId" UUID NOT NULL REFERENCES "CommercialSelection"("awardId"),
"lot" UUID NOT NULL, "stage" TEXT NOT NULL, "agreement" TEXT NOT NULL,"evidence" TEXT,"version" INTEGER,"manifest" TEXT,
"quantities" TEXT[] NOT NULL,"rejected" TEXT[] NOT NULL,"contested" TEXT[] NOT NULL,"observedAt" BIGINT);
CREATE INDEX "DeliveryOperation_awardId_lot_idx" ON "DeliveryOperation"("awardId","lot");
