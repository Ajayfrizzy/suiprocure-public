CREATE TABLE "EvidenceRetrievalManifest" (
 "versionId" UUID PRIMARY KEY REFERENCES "EvidenceVersion"("id"),
 "canonical" TEXT NOT NULL
);
CREATE TRIGGER protect_evidence_retrieval_manifest BEFORE UPDATE OR DELETE ON "EvidenceRetrievalManifest"
FOR EACH ROW EXECUTE FUNCTION protect_evidence_version();
