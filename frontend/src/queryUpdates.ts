import type { QueryClient, QueryFunctionContext } from "@tanstack/react-query";

// A refetch triggered by a completed mutation must observe that write immediately.
export function readOptions({
  signal,
  client,
  queryKey,
}: QueryFunctionContext) {
  return {
    signal,
    headers: client.getQueryState(queryKey)?.isInvalidated
      ? { "X-Read-Consistency": "primary" }
      : undefined,
  };
}
const taskQueries = [
  "tasks",
  "task-board",
  "task",
  "stats",
  "departments",
  "notifications",
  "report-preview",
  "audit",
];
function invalidate(client: QueryClient, keys: string[]) {
  return Promise.all(
    keys.map((key) => client.invalidateQueries({ queryKey: [key] })),
  );
}
export function invalidateTaskData(client: QueryClient) {
  return invalidate(client, taskQueries);
}
export function invalidateForChange(client: QueryClient, url: string) {
  if (url.startsWith("/notifications"))
    return invalidate(client, ["notifications"]);
  if (url.startsWith("/tasks")) return invalidateTaskData(client);
  if (url.startsWith("/users"))
    return invalidate(client, [
      "users",
      "assignment",
      "departments",
      "stats",
      "audit",
      "report-preview",
    ]);
  if (url.startsWith("/departments"))
    return invalidate(client, [
      "departments",
      "assignment",
      "stats",
      "report-preview",
    ]);
  return invalidate(client, ["roles", "audit", "report-preview"]);
}
