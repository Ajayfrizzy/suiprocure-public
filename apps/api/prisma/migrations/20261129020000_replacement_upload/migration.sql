ALTER TABLE "EvidenceUpload" ADD COLUMN "rootId" UUID REFERENCES "EvidenceUpload"("id"),
 ADD COLUMN "revision" INTEGER NOT NULL DEFAULT 1, ADD COLUMN "previousDigest" TEXT,
 ALTER COLUMN "operationId" DROP NOT NULL,
 ADD CHECK (("rootId" IS NULL AND "revision"=1 AND "operationId" IS NOT NULL) OR
 ("rootId" IS NOT NULL AND "revision">1 AND "previousDigest" IS NOT NULL AND "operationId" IS NULL));
CREATE UNIQUE INDEX "EvidenceUpload_rootId_revision_key" ON "EvidenceUpload" ("rootId","revision");
