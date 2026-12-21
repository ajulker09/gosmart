ALTER TABLE "Trip" ADD COLUMN "confirmationKey" UUID;

CREATE UNIQUE INDEX "Trip_userId_confirmationKey_key"
ON "Trip"("userId", "confirmationKey");
