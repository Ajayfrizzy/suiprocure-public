-- CreateTable
CREATE TABLE "ProcurementRfq" (
    "id" UUID NOT NULL,
    "buyer" UUID NOT NULL,
    "specification" TEXT NOT NULL,
    "unit" TEXT NOT NULL,
    "quantity" DECIMAL(39,0) NOT NULL,
    "closesAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProcurementRfq_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProcurementRecipient" (
    "rfqId" UUID NOT NULL,
    "supplier" UUID NOT NULL,

    CONSTRAINT "ProcurementRecipient_pkey" PRIMARY KEY ("rfqId","supplier")
);

-- CreateTable
CREATE TABLE "ProcurementQuote" (
    "rfqId" UUID NOT NULL,
    "supplier" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "totalMist" DECIMAL(39,0) NOT NULL,
    "digest" TEXT NOT NULL,

    CONSTRAINT "ProcurementQuote_pkey" PRIMARY KEY ("rfqId","supplier","version")
);

-- CreateIndex
CREATE INDEX "ProcurementRfq_buyer_idx" ON "ProcurementRfq"("buyer");

-- CreateIndex
CREATE INDEX "ProcurementRecipient_supplier_idx" ON "ProcurementRecipient"("supplier");

-- AddForeignKey
ALTER TABLE "ProcurementRecipient" ADD CONSTRAINT "ProcurementRecipient_rfqId_fkey" FOREIGN KEY ("rfqId") REFERENCES "ProcurementRfq"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcurementQuote" ADD CONSTRAINT "ProcurementQuote_rfqId_supplier_fkey" FOREIGN KEY ("rfqId", "supplier") REFERENCES "ProcurementRecipient"("rfqId", "supplier") ON DELETE RESTRICT ON UPDATE CASCADE;

