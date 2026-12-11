ALTER TABLE "DeliveryOperation"
 ADD COLUMN "sequence" INTEGER,
 ADD COLUMN "revision" INTEGER,
 ADD COLUMN "requestExpiry" TEXT,
 ADD COLUMN "historical" BOOLEAN;
CREATE UNIQUE INDEX "delivery_revision_once" ON "DeliveryOperation" ("agreement","lot","stage","sequence")
 WHERE "sequence" IS NOT NULL AND "observedAt" IS NOT NULL;
