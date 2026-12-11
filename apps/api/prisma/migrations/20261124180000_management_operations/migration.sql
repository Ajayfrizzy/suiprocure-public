CREATE TABLE "ManagementOperation" (
 "id" uuid PRIMARY KEY, "organization" uuid NOT NULL, "wallet" text NOT NULL,
 "authorityId" text NOT NULL, "generation" text NOT NULL, "action" text NOT NULL,
 "transaction" text NOT NULL, "digest" text UNIQUE, "state" text NOT NULL DEFAULT 'AWAITING_SIGNATURE',
 "checkpoint" bigint, "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "ManagementOperation_state_createdAt_idx" ON "ManagementOperation" ("state","createdAt");
