CREATE TABLE "CustodyOperation" (
 id UUID PRIMARY KEY REFERENCES "ManagementOperation"(id), lot UUID NOT NULL, award UUID NOT NULL,
 agreement TEXT NOT NULL, sequence INTEGER NOT NULL, stage INTEGER NOT NULL, organization UUID NOT NULL,
 authority TEXT NOT NULL, actor TEXT NOT NULL, carrier UUID NOT NULL, "carrierAuthority" TEXT NOT NULL,
 wallet TEXT NOT NULL, document TEXT NOT NULL, version INTEGER NOT NULL, manifest TEXT NOT NULL, quantities TEXT[] NOT NULL
);
CREATE INDEX "CustodyOperation_lot_sequence_idx" ON "CustodyOperation"(lot,sequence);
