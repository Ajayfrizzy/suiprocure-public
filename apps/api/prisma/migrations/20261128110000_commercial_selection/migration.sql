-- CreateTable
CREATE TABLE "PurchaseRequest" (
    "id" UUID NOT NULL,
    "buyer" UUID NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'DRAFT',
    "lines" JSONB NOT NULL,
    "rfqId" UUID,

    CONSTRAINT "PurchaseRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommercialSelection" (
    "rfqId" UUID NOT NULL,
    "supplier" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "quoteDigest" TEXT NOT NULL,
    "canonicalBytes" BYTEA NOT NULL,
    "manifestDigest" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommercialSelection_pkey" PRIMARY KEY ("rfqId")
);

-- CreateIndex
CREATE UNIQUE INDEX "PurchaseRequest_rfqId_key" ON "PurchaseRequest"("rfqId");

-- CreateIndex
CREATE INDEX "PurchaseRequest_buyer_idx" ON "PurchaseRequest"("buyer");

-- CreateIndex
CREATE UNIQUE INDEX "CommercialSelection_manifestDigest_key" ON "CommercialSelection"("manifestDigest");

