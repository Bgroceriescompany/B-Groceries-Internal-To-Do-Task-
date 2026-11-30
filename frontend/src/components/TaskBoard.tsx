import { readOptions } from "../queryUpdates";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { api, type Task } from "../api";
import { Badge, Pagination } from "./ListControls";
import { Button } from "./ui/button";
const stages = ["TODO", "IN_PROGRESS", "IN_REVIEW", "COMPLETED", "REJECTED"];
type Card = Pick<Task, "id" | "title" | "dueAt" | "priority"> & {
  assignee: { name: string };
  creator: { name: string };
  department: { name: string };
};
type Column = { page: number; limit: number; total: number; items: Card[] };
export default function TaskBoard({
  status: filter,
  search,
  sort,
  period,
  onSelect,
}: {
  status: string;
  search: string;
  sort: string;
  period: string;
  onSelect: (id: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const [pages, setPages] = useState<Record<string, number>>({});
  const limit = 10;
  const overdue = filter === "OVERDUE";
  const visible = stages.filter(
    (stage) =>
      !filter || stage === filter || (overdue && stage !== "COMPLETED"),
  );
  const query = useQuery<Record<string, Column>>({
    queryKey: ["task-board", filter, period, search, sort, pages],
    placeholderData: (previous) => previous,
    refetchInterval: period === "week" ? 60000 : false,
    queryFn: async (ctx) =>
      (
        await api.get<Record<string, Column>>("/tasks/board", {
          ...readOptions(ctx),
          params: {
            status: overdue ? undefined : filter || undefined,
            period,
            search,
            sort,
            overdue: overdue ? 1 : undefined,
            limit,
            ...Object.fromEntries(
              Object.entries(pages).map(([s, p]) => ["page_" + s, p]),
            ),
          },
        })
      ).data,
  });
  useEffect(() => {
    if (!query.data || query.isPlaceholderData) return;
    const next = { ...pages };
    let changed = false;
    for (const [stage, col] of Object.entries(query.data)) {
      const last = Math.max(1, Math.ceil(col.total / limit));
      if (col.page > last) {
        next[stage] = last;
        changed = true;
      }
    }
    if (changed) setPages(next);
  }, [pages, query.data, query.isPlaceholderData]);
  return (
    <div className="task-board">
      {visible.map((status) => {
        const page = pages[status] ?? 1;
        const cached = query.data?.[status];
        const column = cached?.page === page ? cached : undefined;
        const total = column?.total ?? 0;
        return (
          <section className="task-column" key={status}>
            <h3>
              <Badge value={status} />
              <span>{column && total}</span>
            </h3>
            {!column && query.isFetching && <p>{t("loading")}</p>}
            {query.isError && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => query.refetch()}
              >
                {t("retry")}
              </Button>
            )}
            {column?.items.length === 0 && <p>{t("noTasksInStage")}</p>}
            {column?.items.map((task) => (
              <button
                className="board-task"
                key={task.id}
                onClick={() => onSelect(task.id)}
              >
                <strong>{task.title}</strong>
                <small>
                  {task.assignee.name} · {task.department.name}
                </small>
                <small>
                  {t("assignedByName", { name: task.creator?.name ?? "—" })}
                </small>
                <span>
                  <Badge value={task.priority} />
                  <time dateTime={task.dueAt}>
                    {new Date(task.dueAt).toLocaleDateString(
                      i18n.language === "km" ? "km-KH" : "en-GB",
                      { day: "numeric", month: "short" },
                    )}
                  </time>
                </span>
              </button>
            ))}
            {total > limit && (
              <Pagination
                page={page}
                total={total}
                limit={limit}
                set={(next) =>
                  setPages((previous) => ({ ...previous, [status]: next }))
                }
              />
            )}
          </section>
        );
      })}
    </div>
  );
}
