CREATE TABLE "ProofNotification" (
  subscription TEXT NOT NULL,
  operation UUID NOT NULL,
  PRIMARY KEY (subscription, operation)
);
