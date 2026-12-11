CREATE TABLE "EvidenceUpload" (
 "id" UUID PRIMARY KEY,"organization" UUID NOT NULL,"awardId" UUID NOT NULL,"agreement" TEXT NOT NULL,
 "category" TEXT NOT NULL,"creator" TEXT NOT NULL,"operationId" UUID NOT NULL UNIQUE REFERENCES "ManagementOperation"("id"),
 "policyObject" TEXT UNIQUE,"createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "EvidenceUpload_organization_awardId_idx" ON "EvidenceUpload" ("organization","awardId");
