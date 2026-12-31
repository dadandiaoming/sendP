import { translate as tr, locale } from "./language";
import { TrafficRateChart } from "./WorkbenchCharts";
import type { TrafficSample } from "./workbenchChartData";

const stateColors: Record<string, string> = {
  scheduled: "var(--rx-ink)",
  active: "var(--online)",
  idle: "var(--muted)",
  completed: "var(--accent)",
  stopped: "var(--rx-ink)",
  failed: "var(--danger)",
};
const count = (value: number) => value.toLocaleString(locale());
const size = (value: number) =>
  value >= 1048576
    ? `${(value / 1048576).toFixed(1)} MiB`
    : value >= 1024
      ? `${(value / 1024).toFixed(1)} KiB`
      : `${value} B`;

export default function ConsoleDashboard({
  states,
  totals,
  samples,
  ranked,
  filter,
  observe,
  errors,
}: {
  states: { key: string; label: string; value: number }[];
  totals: { tx: number; rx: number; txBytes: number; errors: number };
  samples: TrafficSample[];
  ranked: { key: string; name: string; tx: number }[];
  filter: (status: string) => void;
  observe: (key: string) => void;
  errors: () => void;
}) {
  const total = states.reduce((sum, state) => sum + state.value, 0);
  let offset = 0;
  const arcs = states.map((state) => {
    const length = total ? (state.value / total) * 100 : 0;
    const arc = { ...state, length, offset };
    offset += length;
    return arc;
  });
  return (
    <section className="console-dashboard" aria-label={tr("项目数据看板")}>
      <dl className="dashboard-totals">
        <div>
          <dt>{tr("发送次数")}</dt>
          <dd>
            {count(totals.tx)} <small>{tr("次")}</small>
          </dd>
          <span>
            {tr("累计写入")} {size(totals.txBytes)}
          </span>
        </div>
        <div>
          <dt>{tr("接收数据帧")}</dt>
          <dd>
            {count(totals.rx)} <small>{tr("帧")}</small>
          </dd>
          <span>{tr("按连接的分帧规则统计")}</span>
        </div>
        <div>
          <dt>{tr("用例总数")}</dt>
          <dd>
            {count(total)} <small>{tr("个")}</small>
          </dd>
          <span>
            {states.find((s) => s.key === "active")?.value ?? 0}{" "}
            {tr("个正在执行")}
          </span>
        </div>
        <div className={totals.errors ? "has-errors" : ""}>
          <dt>{tr("错误事件")}</dt>
          <dd>
            {count(totals.errors)} <small>{tr("条")}</small>
          </dd>
          <button className="text-button" onClick={errors}>
            {tr("查看运行事件")}
          </button>
        </div>
      </dl>
      <div className="dashboard-charts">
        <section
          className="panel dashboard-traffic"
          aria-label={tr("通信速率趋势")}
        >
          <TrafficRateChart samples={samples} />
          {!samples.some((sample) => sample.tx || sample.rx) && (
            <p>{tr("最近 60 秒未记录到收发流量，等待实际采样。")}</p>
          )}
        </section>
        <section
          className="panel dashboard-states"
          aria-labelledby="dashboard-state-title"
        >
          <header>
            <h2 id="dashboard-state-title">{tr("用例状态分布")}</h2>
            <span>{tr("本次会话")}</span>
          </header>
          <div className="dashboard-state-content">
            <svg
              viewBox="0 0 140 140"
              role="img"
              aria-label={`用例状态分布，共 ${total} 个用例：${states.map((s) => `${s.label} ${s.value}`).join("，")}`}
            >
              <circle className="dashboard-ring-base" cx="70" cy="70" r="52" />
              {arcs
                .filter((s) => s.value > 0)
                .map((s) => (
                  <circle
                    key={s.key}
                    cx="70"
                    cy="70"
                    r="52"
                    fill="none"
                    pathLength="100"
                    stroke={stateColors[s.key]}
                    strokeWidth="12"
                    strokeDasharray={`${s.length} ${100 - s.length}`}
                    strokeDashoffset={-s.offset}
                    transform="rotate(-90 70 70)"
                  >
                    <title>{`${s.label}：${s.value} 个`}</title>
                  </circle>
                ))}
              <text
                x="70"
                y="68"
                textAnchor="middle"
                className="dashboard-ring-total"
              >
                {total}
              </text>
              <text
                x="70"
                y="88"
                textAnchor="middle"
                className="dashboard-ring-caption"
              >
                {tr("用例总数")}
              </text>
            </svg>
            <div className="dashboard-state-legend">
              {states.map((s) => (
                <button
                  key={s.key}
                  onClick={() => filter(s.key)}
                  aria-label={`筛选${s.label}用例 ${s.value} 个`}
                >
                  <i style={{ background: stateColors[s.key] }} />
                  <span>{s.label}</span>
                  <b>{s.value}</b>
                </button>
              ))}
            </div>
          </div>
          <p>{tr("点击状态查看对应的用例。")}</p>
        </section>
        <section
          className="panel dashboard-volume"
          aria-labelledby="dashboard-volume-title"
        >
          <header>
            <h2 id="dashboard-volume-title">{tr("用例发送量")}</h2>
            <span>{tr("前 8 · 次")}</span>
          </header>
          {ranked.length ? (
            <ol>
              {ranked.map((row) => (
                <li key={row.key}>
                  <button
                    onClick={() => observe(row.key)}
                    aria-label={`观察 ${row.name}，发送 ${row.tx} 次`}
                  >
                    <span>{row.name}</span>
                    <b>{count(row.tx)}</b>
                    <i>
                      <em
                        style={{ width: `${(row.tx / ranked[0].tx) * 100}%` }}
                      />
                    </i>
                  </button>
                </li>
              ))}
            </ol>
          ) : (
            <div className="dashboard-volume-empty">
              {tr("尚无发送记录")}
              <p>{tr("启动用例后，显示各用例的实际发送量。")}</p>
            </div>
          )}
          {!!ranked.length && <p>{tr("点击用例，切换下方信号曲线。")}</p>}
        </section>
      </div>
    </section>
  );
}
