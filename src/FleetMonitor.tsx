import { useState } from "react";
import { translate as tr } from "./language";
import { caseStatusNames, isCaseActive, type CaseRun } from "./caseRunner";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";

export function fleetMetrics(run: CaseRun, now: number) {
  const waiting = isCaseActive(run) && (run.notBefore ?? 0) > now;
  const age = Math.max(
    0,
    now - (run.lastTxAt ?? Math.max(run.startedAt, run.notBefore ?? 0)),
  );
  const delayed =
    !waiting &&
    run.status === "running" &&
    age > Math.max(1500, run.item.intervalMs * 3);
  const second = Math.floor(now / 1000);
  let bytes = 0;
  for (const sample of run.traffic) {
    if (sample && sample.second >= second - 10 && sample.second < second)
      bytes += sample.tx;
  }
  return {
    waiting,
    delayed,
    abnormal: delayed || run.status === "failed" || run.errors > 0,
    age,
    rate: bytes / 10,
  };
}

export default function FleetMonitor({
  rows,
  now,
  inspect,
}: {
  rows: { key: string; run?: CaseRun }[];
  now: number;
  inspect: (key: string, target: CaseRun) => void;
}) {
  const [query, setQuery] = useState("");
  const [errorsOnly, setErrorsOnly] = useState(false);
  const targets = rows.flatMap(({ key, run }) =>
    (run?.targets ?? [])
      .filter((t) => t.fleetTrain)
      .map((t) => ({ key, t, ...fleetMetrics(t, now) })),
  );
  if (!targets.length) return null;
  const search = query.trim().toLowerCase();
  const visible = targets
    .filter(
      ({ t, abnormal }) =>
        (!errorsOnly || abnormal) &&
        [
          t.fleetTrain,
          t.item.name,
          t.connection.name,
          t.connection.kafkaTopic,
          t.connection.protocol === "kafka" ? t.item.kafkaPartition : undefined,
        ].some((v) =>
          String(v ?? "")
            .toLowerCase()
            .includes(search),
        ),
    )
    .sort((a, b) => Number(b.abnormal) - Number(a.abnormal));
  return (
    <section className="panel console-cases">
      <div className="panel-heading">
        <h2>{tr("多车实时监控")}</h2>
        <span>
          {new Set(targets.map((r) => r.t.fleetTrain)).size} {tr("列车")} ·{" "}
          {targets.length} {tr("个连接")} · {tr("异常连接")}{" "}
          {targets.filter((r) => r.abnormal).length}
        </span>
      </div>
      <div className="console-filters flex-wrap">
        <Input
          aria-label={tr("搜索多车连接")}
          placeholder={tr("车号、用例、地址、Topic 或分区")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <label className="check-label">
          <input
            type="checkbox"
            checked={errorsOnly}
            onChange={(e) => setErrorsOnly(e.target.checked)}
          />
          {tr("仅看异常")}
        </label>
        <span className="help-text">
          {tr("运行中超过 3 个发送周期且超过 1.5 秒未发送时标记延迟。")}
        </span>
      </div>
      <div className="console-table-scroll" style={{ maxHeight: 380 }}>
        <table className="console-table">
          <thead>
            <tr>
              {[
                "车号",
                "用例",
                "通信地址",
                "指定分区",
                "状态",
                "间隔 (ms)",
                "发送次数",
                "近 10 秒均速 (B/s)",
                "距上次发送",
                "错误次数",
                "最近消息",
              ].map((x) => (
                <th key={x}>{tr(x)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visible.map(
              ({ key, t, waiting, delayed, abnormal, age, rate }) => (
                <tr key={t.id}>
                  <td>
                    <Button
                      variant="link"
                      size="sm"
                      onClick={() => inspect(key, t)}
                    >
                      {t.fleetTrain}
                    </Button>
                  </td>
                  <td>{t.item.name}</td>
                  <td>
                    {t.connection.name}
                    <small>
                      {t.connection.protocol === "kafka"
                        ? t.connection.kafkaTopic
                        : t.connection.protocol}
                    </small>
                  </td>
                  <td>
                    {t.connection.protocol === "kafka"
                      ? (t.item.kafkaPartition ?? tr("自动"))
                      : "—"}
                  </td>
                  <td style={{ color: abnormal ? "var(--danger)" : undefined }}>
                    {waiting
                      ? tr("等待错峰")
                      : delayed
                        ? tr("发送延迟")
                        : tr(caseStatusNames[t.status])}
                  </td>
                  <td>{t.item.intervalMs}</td>
                  <td>{t.tx}</td>
                  <td>{rate.toFixed(1)}</td>
                  <td>
                    {t.lastTxAt == null ? "—" : (age / 1000).toFixed(1) + " s"}
                  </td>
                  <td>{t.errors}</td>
                  <td className="max-w-64 truncate" title={t.message}>
                    {t.message}
                  </td>
                </tr>
              ),
            )}
            {!visible.length && (
              <tr>
                <td colSpan={11}>{tr("没有匹配的列车连接")}</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
