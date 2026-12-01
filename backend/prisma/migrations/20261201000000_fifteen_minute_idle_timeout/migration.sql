BEGIN;
ALTER TABLE "User" DROP CONSTRAINT "User_idleTimeoutMinutes_check",
  ALTER COLUMN "idleTimeoutMinutes" SET DEFAULT 15,
  ADD CONSTRAINT "User_idleTimeoutMinutes_check" CHECK ("idleTimeoutMinutes" IN (1, 3, 5, 15));
UPDATE "User" SET "idleTimeoutMinutes" = 15;
COMMIT;
