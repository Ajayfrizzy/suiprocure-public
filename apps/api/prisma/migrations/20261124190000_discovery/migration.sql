ALTER TABLE "ManagementOperation" ADD COLUMN "scanCheckpoint" bigint;
ALTER TABLE "ManagementOperation" ADD COLUMN "scanEnd" bigint;
ALTER TABLE "ManagementOperation" ADD COLUMN "scanCursor" text;
UPDATE "ManagementOperation" SET state='UNRESOLVED' WHERE state='AWAITING_SIGNATURE';
