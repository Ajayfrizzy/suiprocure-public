ALTER TABLE "CommercialSelection" ADD COLUMN "ratificationStarted" BOOLEAN NOT NULL DEFAULT false;
CREATE TABLE "SupersededSelection" (
  "manifestDigest" TEXT PRIMARY KEY, "rfqId" UUID NOT NULL,
  "canonicalBytes" BYTEA NOT NULL, "replacementDigest" TEXT NOT NULL UNIQUE,
  "supersededBy" TEXT NOT NULL, "selectedAt" TIMESTAMP(3) NOT NULL,
  "supersededAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "SupersededSelection_rfqId_idx" ON "SupersededSelection" ("rfqId");
CREATE FUNCTION protect_superseded_selection() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Selection history is immutable';
END;
$$;
CREATE TRIGGER protect_selection_history BEFORE UPDATE OR DELETE ON "SupersededSelection"
FOR EACH ROW EXECUTE FUNCTION protect_superseded_selection();
