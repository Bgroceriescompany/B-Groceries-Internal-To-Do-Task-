import type { QueryClient } from "@tanstack/react-query";

const taskQueries = [
  "tasks",
  "task-board",
  "task",
  "stats",
  "departments",
  "notifications",
  "report-preview",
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
      "report-preview",
    ]);
  if (url.startsWith("/departments"))
    return invalidate(client, [
      "departments",
      "assignment",
      "stats",
      "report-preview",
    ]);
  return invalidate(client, ["roles", "report-preview"]);
}
