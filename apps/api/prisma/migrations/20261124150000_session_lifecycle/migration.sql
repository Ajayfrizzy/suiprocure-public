ALTER TABLE "WalletSession" RENAME COLUMN "organization" TO "requestedOrganization";
CREATE TABLE "SecurityAudit" (
  "sequence" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "actor" text NOT NULL, "action" text NOT NULL, "objectId" text NOT NULL,
  "occurredAt" timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
  "previousHash" text NOT NULL, "recordHash" text NOT NULL UNIQUE
);
CREATE FUNCTION append_security_audit(actor text, action text, object_id text)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  previous text;
  occurred timestamptz(3) := clock_timestamp();
  record_bytes bytea;
BEGIN
  PERFORM pg_advisory_xact_lock(413201);
  SELECT "recordHash" INTO previous FROM "SecurityAudit" ORDER BY "sequence" DESC LIMIT 1;
  previous := coalesce(previous, repeat('0',64));
  record_bytes := convert_to(jsonb_build_array('suiprocure.audit.v1', previous,
      to_char(occurred AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      actor,action,object_id)::text,'UTF8');
  INSERT INTO "SecurityAudit" ("actor","action","objectId","occurredAt","previousHash","recordHash")
    VALUES(actor,action,object_id,occurred,previous,encode(sha256(record_bytes),'hex'));
END $$;
CREATE TABLE "ChallengeLimit" (
  "key" text PRIMARY KEY, "window" timestamptz NOT NULL, "count" integer NOT NULL
);
