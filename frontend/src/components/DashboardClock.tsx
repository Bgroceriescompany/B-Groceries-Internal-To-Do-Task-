import React, { useEffect, useState } from "react";
import { Clock3 } from "lucide-react";
import "./DashboardClock.css";

export default function DashboardClock({
  isKh,
  compact = false,
  className = "",
}: {
  isKh: boolean;
  compact?: boolean;
  className?: string;
}) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const update = () => setNow(new Date());
    const timer = setInterval(update, 1000);
    window.addEventListener("focus", update);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", update);
    };
  }, []);
  const locale = isKh ? "km-KH" : "en-GB";
  const fullDate = now.toLocaleDateString(locale, {
    timeZone: "Asia/Bangkok",
    weekday: "long",
    day: "2-digit",
    month: "long",
    year: "numeric",
  });
  return (
    <div
      className={`navigation-live-clock ${compact ? "compact" : ""} ${className}`}
      title={`${fullDate} · UTC+7`}
      aria-label={isKh ? "កាលបរិច្ឆេទ និងម៉ោងបច្ចុប្បន្ន" : "Current date and time"}
    >
      <Clock3 size={18} aria-hidden="true" />
      <time dateTime={now.toISOString()}>
        <span>
          {compact
            ? now.toLocaleDateString(locale, {
                timeZone: "Asia/Bangkok",
                day: "2-digit",
                month: "short",
                year: "numeric",
              })
            : fullDate}
        </span>
        <strong>
          {now.toLocaleTimeString(locale, {
            timeZone: "Asia/Bangkok",
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit",
            hour12: false,
          })}{" "}
          <small>UTC+7</small>
        </strong>
      </time>
    </div>
  );
}
