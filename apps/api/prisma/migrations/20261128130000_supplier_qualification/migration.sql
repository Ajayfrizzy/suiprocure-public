CREATE TABLE "SupplierQualification" (
  "buyer" UUID NOT NULL, "supplier" UUID NOT NULL, "rfqId" UUID NOT NULL,
  "evidenceId" TEXT NOT NULL, "issuer" TEXT NOT NULL, "expiresAt" TIMESTAMP(3) NOT NULL,
  "checkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("buyer","supplier","rfqId","evidenceId"),
  FOREIGN KEY ("rfqId","supplier") REFERENCES "ProcurementRecipient" ("rfqId","supplier")
);
CREATE INDEX "SupplierQualification_buyer_supplier_idx" ON "SupplierQualification" ("buyer","supplier");
