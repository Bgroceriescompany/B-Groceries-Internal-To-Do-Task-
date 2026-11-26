ALTER TABLE "RolePolicy" ADD COLUMN "modifyModules" TEXT[] NOT NULL DEFAULT '{}';

-- Preserve the actions previously available to roles with saved module policies.
UPDATE "RolePolicy" p
SET "modifyModules" = ARRAY(
  SELECT m FROM unnest(p."modules") AS m
  WHERE m IN ('tasks', 'notifications')
     OR (m = 'approvals' AND p.role <> 'EMPLOYEE')
     OR (m = 'departments' AND p.role IN ('DIRECTOR', 'ADMIN'))
     OR (m = 'employees' AND p.role = 'ADMIN')
);

CREATE INDEX "Task_createdAt_idx" ON "Task" ("createdAt");
