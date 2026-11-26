CREATE TABLE "SessionFamily" (
  "id" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "revokedAt" TIMESTAMP(3),
  CONSTRAINT "SessionFamily_pkey" PRIMARY KEY ("id")
);
INSERT INTO "SessionFamily" ("id", "userId", "revokedAt")
  SELECT DISTINCT "familyId", "userId", CURRENT_TIMESTAMP FROM "Session";
CREATE INDEX "SessionFamily_userId_idx" ON "SessionFamily"("userId");
ALTER TABLE "SessionFamily" ADD CONSTRAINT "SessionFamily_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Session" ADD CONSTRAINT "Session_familyId_fkey"
  FOREIGN KEY ("familyId") REFERENCES "SessionFamily"("id") ON DELETE CASCADE ON UPDATE CASCADE;
