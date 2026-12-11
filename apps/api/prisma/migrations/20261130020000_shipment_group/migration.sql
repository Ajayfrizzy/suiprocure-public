ALTER TABLE "ShipmentPlan" ADD COLUMN "shipmentId" UUID;
UPDATE "ShipmentPlan" SET "shipmentId"="id" WHERE "shipmentId" IS NULL;
