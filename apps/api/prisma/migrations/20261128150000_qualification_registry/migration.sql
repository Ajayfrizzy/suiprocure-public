CREATE TABLE "QualificationIssuer" (
 "realm" TEXT NOT NULL, "wallet" TEXT NOT NULL, "category" TEXT NOT NULL,
 "state" TEXT NOT NULL CHECK ("state" IN ('ACTIVE','SUSPENDED','REVOKED')),
 PRIMARY KEY ("realm","wallet","category")
);
CREATE TABLE "BusinessCredential" (
 "realm" TEXT NOT NULL, "id" UUID NOT NULL, "issuer" TEXT NOT NULL, "category" TEXT NOT NULL,
 "supplier" UUID NOT NULL, "buyer" UUID NOT NULL, "profile" TEXT NOT NULL,
 "evidenceDigest" TEXT NOT NULL, "expiresAt" TIMESTAMP(3) NOT NULL,
 "signature" TEXT NOT NULL, "revoked" BOOLEAN NOT NULL DEFAULT FALSE,
 PRIMARY KEY ("realm","id"),
 FOREIGN KEY ("realm","issuer","category") REFERENCES "QualificationIssuer" ("realm","wallet","category")
);
CREATE INDEX "BusinessCredential_realm_buyer_supplier_category_idx"
 ON "BusinessCredential" ("realm","buyer","supplier","category");
