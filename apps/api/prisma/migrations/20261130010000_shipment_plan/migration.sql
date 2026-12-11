CREATE TABLE "ShipmentPlan" (
 "id" UUID PRIMARY KEY, "awardId" UUID NOT NULL REFERENCES "CommercialSelection"("awardId"),
 "agreement" TEXT NOT NULL, "manifestDigest" TEXT NOT NULL, "lineId" TEXT NOT NULL,
 "quantity" DECIMAL(39,0) NOT NULL CHECK ("quantity" > 0),
 "supplier" UUID NOT NULL, "planner" TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "ShipmentPlan_awardId_lineId_idx" ON "ShipmentPlan" ("awardId","lineId");
