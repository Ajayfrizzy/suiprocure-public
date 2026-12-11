-- CreateTable
CREATE TABLE "ServiceAuditEvent" (
    "id" UUID NOT NULL,
    "kind" VARCHAR(100) NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "details" JSONB,

    CONSTRAINT "ServiceAuditEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ServiceAuditEvent_occurredAt_idx" ON "ServiceAuditEvent"("occurredAt");
