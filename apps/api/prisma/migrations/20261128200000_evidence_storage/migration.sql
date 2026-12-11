CREATE TABLE "EvidenceStorage" (
 "uploadId" uuid PRIMARY KEY REFERENCES "EvidenceUpload"("id"), "blobId" text NOT NULL, "rootHash" text NOT NULL,
 "size" integer NOT NULL CHECK ("size">0), "epochs" integer NOT NULL CHECK ("epochs">0),
 "ciphertextDigest" text NOT NULL, "registerId" uuid UNIQUE NOT NULL REFERENCES "ManagementOperation"("id"),
 "certifyId" uuid UNIQUE REFERENCES "ManagementOperation"("id"), "objectId" text, "endEpoch" integer, "certifiedAt" bigint
);
