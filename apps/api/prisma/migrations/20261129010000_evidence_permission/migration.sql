CREATE TABLE "EvidencePermission" (
 "operationId" UUID PRIMARY KEY REFERENCES "ManagementOperation"("id"),
 "versionId" UUID NOT NULL REFERENCES "EvidenceVersion"("id"),
 "documentId" UUID NOT NULL REFERENCES "EvidenceUpload"("id"),
 "awardId" UUID NOT NULL,
 "recipientOrganization" UUID NOT NULL,
 "recipientAuthority" TEXT NOT NULL,
 "wallet" TEXT NOT NULL,
 "expiresAt" TIMESTAMP(3) NOT NULL,
 "revoke" BOOLEAN NOT NULL,
 "confirmed" BOOLEAN NOT NULL DEFAULT FALSE,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "EvidencePermission_versionId_recipientOrganization_wallet_cr_idx"
ON "EvidencePermission" ("versionId","recipientOrganization","wallet","createdAt");
ALTER TABLE "EvidenceVersion" ADD COLUMN "retrievalManifest" TEXT;
