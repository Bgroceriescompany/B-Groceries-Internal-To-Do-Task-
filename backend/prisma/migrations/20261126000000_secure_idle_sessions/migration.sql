ALTER TABLE "User" ADD COLUMN "idleTimeoutMinutes" INTEGER NOT NULL DEFAULT 3;
ALTER TABLE "User" ADD CONSTRAINT "User_idleTimeoutMinutes_check"
  CHECK ("idleTimeoutMinutes" IN (1, 3, 5));
ALTER TABLE "Session" ADD COLUMN "lastActivityAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "Session" ADD COLUMN "credentialVersion" INTEGER NOT NULL DEFAULT 0;
CREATE INDEX "Session_userId_revokedAt_idx" ON "Session"("userId", "revokedAt");
-- Older JWTs have no session binding. Require a fresh sign-in after this upgrade.
UPDATE "Session" SET "revokedAt" = CURRENT_TIMESTAMP WHERE "revokedAt" IS NULL;
