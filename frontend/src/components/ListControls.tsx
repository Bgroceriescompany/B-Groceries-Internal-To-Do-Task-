import { useTranslation } from "react-i18next";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "./ui/button";
export function Badge({ value }: { value: string }) {
  const { t } = useTranslation();
  return <span className={"badge " + value.toLowerCase()}>{t(value)}</span>;
}

export function Pagination({
  page,
  total,
  limit,
  set,
}: {
  page: number;
  total: number;
  limit: number;
  set: (v: number) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="pagination">
      <span>
        {t("page")} {page} {t("of")} {Math.max(1, Math.ceil(total / limit))} ·{" "}
        {total}
      </span>
      <div>
        <Button
          size="sm"
          variant="outline"
          disabled={page <= 1}
          onClick={() => set(page - 1)}
          aria-label={t("previous")}
        >
          <ChevronLeft size={16} />
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={page * limit >= total}
          onClick={() => set(page + 1)}
          aria-label={t("next")}
        >
          <ChevronRight size={16} />
        </Button>
      </div>
    </div>
  );
}
