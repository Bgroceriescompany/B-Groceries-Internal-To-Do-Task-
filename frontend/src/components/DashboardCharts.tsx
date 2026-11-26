import { useTranslation } from "react-i18next";
import { ChartNoAxesCombined, ClipboardList } from "lucide-react";
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  PieChart,
  Pie,
  Cell,
} from "recharts";
const colors = ["#8292ac", "#38bdf8", "#ffb547", "#77bc1f", "#fb7185"];
function Empty() {
  const { t } = useTranslation();
  return (
    <div className="empty">
      <ClipboardList size={32} />
      <h3>{t("empty")}</h3>
      <p>{t("emptyTasks")}</p>
    </div>
  );
}
export default function DashboardCharts({
  data,
}: {
  data: {
    departments?: { name: string; completionRate: number }[];
    total?: number;
    statuses?: { name: string; value: number }[];
  };
}) {
  const { t } = useTranslation();
  return (
    <div className="charts-grid">
      <section className="panel">
        <div className="panel-heading">
          <div>
            <h2>{t("departmentPerformance")}</h2>
            <p>{t("completionFormula")}</p>
          </div>
          <ChartNoAxesCombined size={20} />
        </div>
        {data?.departments?.length ? (
          <div className="chart">
            <ResponsiveContainer width="100%" height={240}>
              <BarChart
                data={data.departments}
                margin={{
                  top: 10,
                  right: 10,
                  left: -20,
                  bottom: 0,
                }}
              >
                <CartesianGrid vertical={false} stroke="var(--border)" />
                <XAxis
                  dataKey="name"
                  tickLine={false}
                  axisLine={false}
                  fontSize={12}
                />
                <YAxis
                  domain={[0, 100]}
                  tickLine={false}
                  axisLine={false}
                  fontSize={12}
                  unit="%"
                />
                <Tooltip
                  contentStyle={{
                    background: "var(--surface)",
                    borderColor: "var(--border)",
                    color: "var(--ink)",
                  }}
                  itemStyle={{ color: "var(--ink)" }}
                  formatter={(v: any) => v + "%"}
                />
                <Bar
                  isAnimationActive={false}
                  dataKey="completionRate"
                  name={t("completionRate")}
                  fill="var(--primary)"
                  radius={[5, 5, 0, 0]}
                  maxBarSize={44}
                />
              </BarChart>
            </ResponsiveContainer>
          </div>
        ) : (
          <Empty />
        )}
      </section>
      <section className="panel">
        <div className="panel-heading">
          <h2>{t("taskDistribution")}</h2>
          <ClipboardList size={19} />
        </div>
        {data?.total ? (
          <div className="donut-wrap">
            <div className="donut-chart">
              <ResponsiveContainer width="100%" height={190}>
                <PieChart>
                  <Pie
                    isAnimationActive={false}
                    data={data.statuses}
                    dataKey="value"
                    nameKey="name"
                    innerRadius={58}
                    outerRadius={80}
                    paddingAngle={3}
                  >
                    {colors.map((c) => (
                      <Cell key={c} fill={c} />
                    ))}
                  </Pie>
                  <Tooltip
                    contentStyle={{
                      background: "var(--surface)",
                      borderColor: "var(--border)",
                      color: "var(--ink)",
                    }}
                    itemStyle={{ color: "var(--ink)" }}
                    formatter={(v: any, name: any) => [v, t(name)]}
                  />
                </PieChart>
              </ResponsiveContainer>
              <div className="donut-center">
                <strong>{data.total}</strong>
                <small>{t("totalTasks")}</small>
              </div>
            </div>
            <div className="legend">
              {data.statuses?.map((s: any, i: number) => (
                <div key={s.name}>
                  <i style={{ background: colors[i] }} />
                  <span>{t(s.name)}</span>
                  <strong>{s.value}</strong>
                </div>
              ))}
            </div>
          </div>
        ) : (
          <Empty />
        )}
      </section>
    </div>
  );
}
