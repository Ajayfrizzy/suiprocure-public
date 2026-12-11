CREATE TABLE "AuthorityProjection" (
 "organization" uuid PRIMARY KEY, "authorityId" text NOT NULL UNIQUE,
 "registry" text NOT NULL, "packageId" text NOT NULL, "version" bigint NOT NULL,
 "generation" bigint NOT NULL, "checkpoint" bigint NOT NULL,
 "checkpointDigest" text NOT NULL, "stateHash" text NOT NULL, "snapshot" jsonb NOT NULL
);
