CREATE TABLE "OrganizationContactPreference" (
  "organization" UUID PRIMARY KEY,
  "channel" TEXT NOT NULL CHECK ("channel" IN ('workspace','email')),
  "email" VARCHAR(254),
  CHECK (("channel" = 'email') = ("email" IS NOT NULL))
);
