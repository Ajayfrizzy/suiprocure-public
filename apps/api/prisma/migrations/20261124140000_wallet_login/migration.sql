-- CreateTable
CREATE TABLE "WalletChallenge" (
    "nonce" TEXT NOT NULL,
    "wallet" TEXT NOT NULL,
    "organization" UUID NOT NULL,
    "origin" TEXT NOT NULL,
    "packageId" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WalletChallenge_pkey" PRIMARY KEY ("nonce")
);

-- CreateTable
CREATE TABLE "WalletSession" (
    "tokenHash" TEXT NOT NULL,
    "wallet" TEXT NOT NULL,
    "organization" UUID NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WalletSession_pkey" PRIMARY KEY ("tokenHash")
);

-- CreateIndex
CREATE INDEX "WalletChallenge_expiresAt_idx" ON "WalletChallenge"("expiresAt");

-- CreateIndex
CREATE INDEX "WalletSession_expiresAt_idx" ON "WalletSession"("expiresAt");

