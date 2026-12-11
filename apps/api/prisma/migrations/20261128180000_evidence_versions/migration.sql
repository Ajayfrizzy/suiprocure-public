CREATE TABLE "EvidenceVersion" (
 "id" uuid PRIMARY KEY,"documentId" uuid NOT NULL,"awardId" uuid NOT NULL,"agreement" text NOT NULL,
 "organization" uuid NOT NULL,"wallet" text NOT NULL,"category" text NOT NULL,"version" integer NOT NULL CHECK ("version">0),
 "previousDigest" text,"manifestDigest" text NOT NULL UNIQUE,"statement" text NOT NULL,"signature" text NOT NULL,
 "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE ("documentId","version")
);
CREATE INDEX "EvidenceVersion_awardId_organization_idx" ON "EvidenceVersion" ("awardId","organization");
CREATE FUNCTION protect_evidence_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Evidence versions are immutable'; END;
$$;
CREATE TRIGGER protect_evidence_version BEFORE UPDATE OR DELETE ON "EvidenceVersion"
FOR EACH ROW EXECUTE FUNCTION protect_evidence_version();
