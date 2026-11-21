ALTER TABLE "Notification" ADD COLUMN "taskId" UUID;
CREATE INDEX "Notification_taskId_idx" ON "Notification"("taskId");
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_taskId_fkey"
  FOREIGN KEY ("taskId") REFERENCES "Task"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Link older notifications only when their message and recipient or event match one task.
WITH candidates AS (
  SELECT n."id" AS notification_id, t."id" AS task_id
  FROM "Notification" n
  JOIN "Task" t ON t."assigneeId" = n."userId" AND t."createdAt" <= n."createdAt"
  JOIN "User" creator ON creator."id" = t."creatorId"
  WHERE n."message" IN (
    'New task: ' || t."title",
    'New task: ' || t."title" || ' (assigned by ' || creator."name" || ')',
    'Recurring task: ' || t."title",
    'Due soon: ' || t."title",
    'Overdue: ' || t."title"
  )
  UNION
  SELECT n."id", t."id"
  FROM "Notification" n
  JOIN "TaskHistory" h ON h."createdAt" = n."createdAt"
  JOIN "Task" t ON t."id" = h."taskId"
  WHERE split_part(h."action", ': ', 1) IN ('IN_PROGRESS', 'IN_REVIEW', 'COMPLETED', 'REJECTED')
    AND n."message" = t."title" || ': ' || split_part(h."action", ': ', 1)
), unambiguous AS (
  SELECT notification_id, (array_agg(task_id))[1] AS task_id
  FROM candidates GROUP BY notification_id HAVING COUNT(*) = 1
)
UPDATE "Notification" n SET "taskId" = u.task_id
FROM unambiguous u WHERE n."id" = u.notification_id;
