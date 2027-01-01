import { useState } from "react";
import { LayoutGrid, List, Settings2 } from "lucide-react";
import { translate as tr, locale } from "./language";
import { isCaseActive } from "./caseRunner";
import type { CaseRun } from "./caseRunner";
import { caseConnectionIds } from "./projectModel";
import type { SendCase } from "./projectModel";
import { connectionaddressSummary } from "./projectWorkflow";
import type { ScheduledCase } from "./multiCaseRunner";
import type { Connection } from "./types";
import { formatRate } from "./workbenchChartData";
import { Button } from "@/components/ui/button";

export type EndpointHealthState =
  "online" | "connecting" | "scheduled" | "abnormal" | "idle";

export type EndpointCaseRef = {
  key: string;
  name: string;
  active: boolean;
  scheduled: boolean;
};

export type EndpointSnapshot = {
  connection: Connection;
  protocolTag: string;
  address: string;
  state: EndpointHealthState;
  stateLabel: string;
  abnormal: boolean;
  reconnecting: boolean;
  delayedStreams: number;
  activeStreams: number;
  totalStreams: number;
  activeCasesCount: number;
  scheduledCasesCount: number;
  boundCases: EndpointCaseRef[];
  txBytesRate: number;
  rxBytesRate: number;
  txFramesRate: number;
  rxFramesRate: number;
  tx: number;
  rx: number;
  txBytes: number;
  rxBytes: number;
  errors: number;
  reconnects: number;
  lastTxAt?: number;
  lastTxAgeMs?: number;
  latestMessage: string;
};

export type EndpointSourceRow = {
  key: string;
  item: SendCase;
  run?: CaseRun;
  plan?: ScheduledCase;
};

const VIEW_STORAGE_KEY = "sendp.endpointMonitor.view.v1";

const protocolShortNames: Record<string, string> = {
  kafka: "KAFKA",
  websocket: "WS",
  "tcp-client": "TCP 客户端",
  "tcp-server": "TCP 服务端",
  udp: "UDP",
};

const formatCount = (n: number) => n.toLocaleString(locale());
const formatBytes = (n: number) =>
  n >= 1048576
    ? `${(n / 1048576).toFixed(1)} MiB`
    : n >= 1024
      ? `${(n / 1024).toFixed(1)} KiB`
      : `${n} B`;

export function aggregateEndpointMetrics(
  connections: readonly Connection[],
  rows: readonly EndpointSourceRow[],
  now: number,
): EndpointSnapshot[] {
  const currentSecond = Math.floor(now / 1000);
  return connections.map((connection) => {
    const boundCases: EndpointCaseRef[] = [];
    const streams: CaseRun[] = [];
    let activeCasesCount = 0;
    let scheduledCasesCount = 0;

    for (const row of rows) {
      const ids = caseConnectionIds(row.item);
      const isBound = ids.includes(connection.id);
      const isPlanned = Boolean(
        row.plan?.connectionIds.includes(connection.id),
      );
      const rowTargets = (
        row.run?.targets ?? (row.run ? [row.run] : [])
      ).filter((t) => t.connection.id === connection.id);
      const rowActive = rowTargets.some(isCaseActive);

      if (isBound || rowTargets.length > 0 || isPlanned) {
        if (rowActive) activeCasesCount++;
        if (isPlanned && !rowActive) scheduledCasesCount++;
        boundCases.push({
          key: row.key,
          name: row.item.name,
          active: rowActive,
          scheduled: isPlanned && !rowActive,
        });
      }
      for (const target of rowTargets) {
        streams.push(target);
      }
    }

    let activeStreams = 0;
    let runningStreams = 0;
    let delayedStreams = 0;
    let failedStreams = 0;
    let reconnecting = false;
    let waitingClient = false;
    let waitingStagger = false;

    let tx = 0;
    let rx = 0;
    let txBytes = 0;
    let rxBytes = 0;
    let errors = 0;
    let reconnects = 0;
    let txBytes10s = 0;
    let rxBytes10s = 0;
    let txFrames10s = 0;
    let rxFrames10s = 0;
    let lastTxAt: number | undefined;
    let latestEventTime = -1;
    let latestMessage = "";

    for (const stream of streams) {
      tx += stream.tx;
      rx += stream.rx;
      txBytes += stream.txBytes;
      rxBytes += stream.rxBytes;
      errors += stream.errors;
      reconnects +=
        stream.reconnects ??
        stream.events.filter((e) => e.kind === "reconnecting").length;

      if (
        stream.lastTxAt !== undefined &&
        (lastTxAt === undefined || stream.lastTxAt > lastTxAt)
      ) {
        lastTxAt = stream.lastTxAt;
      }

      for (const sample of stream.traffic) {
        if (
          sample &&
          sample.second >= currentSecond - 10 &&
          sample.second < currentSecond
        ) {
          txBytes10s += sample.tx;
          rxBytes10s += sample.rx;
        }
      }
      if (stream.frameRates) {
        for (const f of stream.frameRates) {
          if (f && f.second >= currentSecond - 10 && f.second < currentSecond) {
            txFrames10s += f.tx;
            rxFrames10s += f.rx;
          }
        }
      }

      const active = isCaseActive(stream);
      if (active) {
        activeStreams++;
        const stagger = (stream.notBefore ?? 0) > now;
        if (stagger) waitingStagger = true;
        if (stream.status === "waiting") waitingClient = true;
        if (stream.status === "running") {
          runningStreams++;
          const age = Math.max(
            0,
            now -
              (stream.lastTxAt ??
                Math.max(stream.startedAt, stream.notBefore ?? 0)),
          );
          if (!stagger && age > Math.max(1500, stream.item.intervalMs * 3)) {
            delayedStreams++;
          }
        }
        const lastLifecycle = stream.events.at(-1);
        if (
          lastLifecycle?.kind === "reconnecting" ||
          stream.message.includes("正在重连")
        ) {
          reconnecting = true;
        }
      } else if (stream.status === "failed") {
        failedStreams++;
      }

      const streamTouch =
        stream.lastTxAt ??
        stream.events.at(-1)?.timestamp ??
        stream.endedAt ??
        stream.startedAt;
      if (stream.message && streamTouch >= latestEventTime) {
        latestEventTime = streamTouch;
        latestMessage = stream.fleetTrain
          ? `${stream.fleetTrain} · ${stream.message}`
          : stream.message;
      }
    }

    const abnormal =
      reconnecting || delayedStreams > 0 || failedStreams > 0 || errors > 0;
    let state: EndpointHealthState = "idle";
    let stateLabel = tr("空闲");

    if (reconnecting) {
      state = "abnormal";
      stateLabel = tr("重连中");
    } else if (activeStreams > 0 && delayedStreams > 0) {
      state = "abnormal";
      stateLabel = tr("发送延迟");
    } else if (failedStreams > 0 && activeStreams === 0) {
      state = "abnormal";
      stateLabel = tr("连接异常");
    } else if (activeStreams > 0 && errors > 0) {
      state = "abnormal";
      stateLabel = tr("运行有误");
    } else if (runningStreams > 0) {
      state = "online";
      stateLabel = tr("在线运行");
    } else if (activeStreams > 0) {
      state = "connecting";
      stateLabel = waitingClient
        ? tr("等待客户端")
        : waitingStagger
          ? tr("等待错峰")
          : tr("连接中");
    } else if (errors > 0) {
      state = "abnormal";
      stateLabel = tr("存在错误");
    } else if (scheduledCasesCount > 0) {
      state = "scheduled";
      stateLabel = tr("已预约");
    } else if (streams.some((s) => s.status === "completed")) {
      state = "idle";
      stateLabel = tr("已完成");
    } else if (streams.some((s) => s.status === "stopped")) {
      state = "idle";
      stateLabel = tr("已停止");
    }

    const protoBase =
      protocolShortNames[connection.protocol] ??
      connection.protocol.toUpperCase();
    const protocolTag =
      connection.protocol === "kafka" &&
      connection.kafkaSecurityProtocol === "SASL_PLAINTEXT"
        ? `${protoBase} · SASL`
        : connection.protocol !== "kafka" &&
            connection.protocol !== "websocket" &&
            connection.transmitFormat === "base64-line"
          ? `${protoBase} · B64`
          : protoBase;

    const address =
      connection.protocol === "tcp-server"
        ? `${tr("监听")} ${connection.localHost}:${connection.localPort}`
        : connectionaddressSummary(connection);

    return {
      connection,
      protocolTag,
      address,
      state,
      stateLabel,
      abnormal,
      reconnecting,
      delayedStreams,
      activeStreams,
      totalStreams: streams.length,
      activeCasesCount,
      scheduledCasesCount,
      boundCases,
      txBytesRate: txBytes10s / 10,
      rxBytesRate: rxBytes10s / 10,
      txFramesRate: txFrames10s / 10,
      rxFramesRate: rxFrames10s / 10,
      tx,
      rx,
      txBytes,
      rxBytes,
      errors,
      reconnects,
      lastTxAt,
      lastTxAgeMs:
        lastTxAt !== undefined ? Math.max(0, now - lastTxAt) : undefined,
      latestMessage:
        latestMessage ||
        (boundCases.length
          ? `${tr("已关联")} ${boundCases.length} ${tr("个发送用例")}`
          : tr("尚未关联发送用例")),
    };
  });
}

export default function EndpointMonitor({
  connections,
  rows,
  now,
  onEditConnection,
  onObserveCase,
}: {
  connections: readonly Connection[];
  rows: readonly EndpointSourceRow[];
  now: number;
  onEditConnection: (connectionId: string) => void;
  onObserveCase: (caseKey: string) => void;
}) {
  const [viewMode, setViewMode] = useState<"cards" | "list">(() => {
    try {
      return localStorage.getItem(VIEW_STORAGE_KEY) === "list"
        ? "list"
        : "cards";
    } catch {
      return "cards";
    }
  });
  const [abnormalOnly, setAbnormalOnly] = useState(false);

  if (!connections.length) return null;

  function changeView(next: "cards" | "list") {
    setViewMode(next);
    try {
      localStorage.setItem(VIEW_STORAGE_KEY, next);
    } catch {
      // Ignore storage failures in preview/restricted environments.
    }
  }

  const snapshots = aggregateEndpointMetrics(connections, rows, now);
  const activeEndpoints = snapshots.filter((s) => s.activeStreams > 0).length;
  const abnormalEndpoints = snapshots.filter((s) => s.abnormal).length;
  const visible = abnormalOnly
    ? snapshots.filter((s) => s.abnormal)
    : snapshots;

  return (
    <section className="endpoint-monitor" aria-label={tr("通信地址实时监控")}>
      <div className="endpoint-monitor-bar">
        <div className="endpoint-monitor-title">
          <h2>{tr("通信地址实时监控")}</h2>
          <span className="endpoint-monitor-summary">
            {snapshots.length} {tr("个地址")} · {activeEndpoints} {tr("个活跃")}
            {abnormalEndpoints > 0 ? (
              <>
                {" · "}
                <span className="is-danger">
                  {abnormalEndpoints} {tr("个异常")}
                </span>
              </>
            ) : (
              ` · 0 ${tr("个异常")}`
            )}
          </span>
        </div>

        <div className="endpoint-monitor-controls">
          <label className="check-label">
            <input
              type="checkbox"
              checked={abnormalOnly}
              onChange={(e) => setAbnormalOnly(e.target.checked)}
            />
            {tr("仅看异常")}
          </label>
          <div
            className="endpoint-view-switch"
            role="group"
            aria-label={tr("端点监控视图")}
          >
            <button
              type="button"
              className={viewMode === "cards" ? "is-active" : ""}
              aria-pressed={viewMode === "cards"}
              onClick={() => changeView("cards")}
            >
              <LayoutGrid size={13} />
              {tr("卡片")}
            </button>
            <button
              type="button"
              className={viewMode === "list" ? "is-active" : ""}
              aria-pressed={viewMode === "list"}
              onClick={() => changeView("list")}
            >
              <List size={13} />
              {tr("列表")}
            </button>
          </div>
        </div>
      </div>

      {visible.length === 0 ? (
        <div className="panel" style={{ padding: "18px", fontSize: 12 }}>
          <span className="help-text">
            {tr("当前所有通信地址运行正常，没有异常端点。")}
          </span>
        </div>
      ) : viewMode === "cards" ? (
        <div className="endpoint-cards-grid">
          {visible.map((ep) => (
            <article
              key={ep.connection.id}
              className={`panel endpoint-card ${ep.abnormal ? "is-abnormal" : ""}`}
            >
              <div className="endpoint-card-head">
                <div className="endpoint-card-id">
                  <div className="endpoint-card-name-row">
                    <span
                      className={`status-dot ${
                        ep.state === "online" || ep.state === "connecting"
                          ? "live"
                          : ""
                      }`}
                    />
                    <strong title={ep.connection.name || tr("未命名地址")}>
                      {ep.connection.name || tr("未命名地址")}
                    </strong>
                    <span className="endpoint-proto-tag">{ep.protocolTag}</span>
                  </div>
                  <div className="endpoint-address" title={ep.address}>
                    {ep.address}
                  </div>
                </div>

                <div className="endpoint-head-right">
                  <span className={`endpoint-state-badge state-${ep.state}`}>
                    {ep.stateLabel}
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    title={`${tr("配置通信地址")} ${ep.connection.name}`}
                    aria-label={`${tr("配置通信地址")} ${ep.connection.name}`}
                    onClick={() => onEditConnection(ep.connection.id)}
                  >
                    <Settings2 size={14} />
                  </Button>
                </div>
              </div>

              <dl className="endpoint-metrics-grid">
                <div className="endpoint-metric">
                  <dt>{tr("近 10 秒发送速率")}</dt>
                  <dd>
                    {formatRate(ep.txBytesRate)}{" "}
                    <small>
                      · {ep.txFramesRate.toFixed(1)} {tr("次/s")}
                    </small>
                  </dd>
                </div>
                <div className="endpoint-metric">
                  <dt>{tr("活跃并发流")}</dt>
                  <dd>
                    {ep.activeStreams}{" "}
                    <small>
                      · {ep.activeCasesCount} / {ep.boundCases.length}{" "}
                      {tr("用例")}
                    </small>
                  </dd>
                </div>
                <div className="endpoint-metric">
                  <dt>{tr("累计发送 (TX)")}</dt>
                  <dd>
                    {formatCount(ep.tx)}{" "}
                    <small>· {formatBytes(ep.txBytes)}</small>
                  </dd>
                </div>
                <div className="endpoint-metric">
                  <dt>{tr("累计接收 (RX)")}</dt>
                  <dd>
                    {formatCount(ep.rx)}{" "}
                    <small>
                      ·{" "}
                      {ep.rxBytesRate > 0
                        ? formatRate(ep.rxBytesRate)
                        : formatBytes(ep.rxBytes)}
                    </small>
                  </dd>
                </div>
              </dl>

              {ep.boundCases.length > 0 && (
                <div className="endpoint-case-pills">
                  {ep.boundCases.slice(0, 4).map((c) => (
                    <button
                      key={c.key}
                      type="button"
                      className={`endpoint-case-pill ${c.active ? "is-live" : ""}`}
                      title={`${tr("观察")} ${c.name}`}
                      onClick={() => onObserveCase(c.key)}
                    >
                      <span>{c.name}</span>
                    </button>
                  ))}
                  {ep.boundCases.length > 4 && (
                    <span className="help-text">
                      +{ep.boundCases.length - 4}
                    </span>
                  )}
                </div>
              )}

              <div className="endpoint-card-foot">
                <span>
                  {tr("重连")} <b>{ep.reconnects}</b> · {tr("错误")}{" "}
                  <b
                    style={
                      ep.errors > 0 ? { color: "var(--danger)" } : undefined
                    }
                  >
                    {ep.errors}
                  </b>
                </span>
                <span>
                  {tr("距上次发送")}:{" "}
                  <b>
                    {ep.lastTxAgeMs !== undefined
                      ? `${(ep.lastTxAgeMs / 1000).toFixed(1)} s`
                      : "—"}
                  </b>
                </span>
              </div>

              <div
                className={`endpoint-message ${ep.abnormal ? "is-danger" : ""}`}
                title={ep.latestMessage}
              >
                {ep.latestMessage}
              </div>
            </article>
          ))}
        </div>
      ) : (
        <div className="panel console-cases">
          <div className="console-table-scroll" style={{ maxHeight: 380 }}>
            <table className="console-table">
              <thead>
                <tr>
                  <th>{tr("通信地址")}</th>
                  <th>{tr("协议与目标")}</th>
                  <th>{tr("状态")}</th>
                  <th>{tr("并发流 / 用例")}</th>
                  <th>{tr("近 10 秒发送")}</th>
                  <th>{tr("累计 TX")}</th>
                  <th>{tr("累计 RX")}</th>
                  <th>{tr("重连 / 错误")}</th>
                  <th>{tr("距上次发送")}</th>
                  <th>{tr("最近消息")}</th>
                  <th>{tr("操作")}</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((ep) => (
                  <tr key={ep.connection.id}>
                    <td>
                      <strong>{ep.connection.name || tr("未命名地址")}</strong>
                    </td>
                    <td>
                      <span className="endpoint-proto-tag">
                        {ep.protocolTag}
                      </span>
                      <small style={{ display: "block", marginTop: 3 }}>
                        {ep.address}
                      </small>
                    </td>
                    <td>
                      <span
                        className={`endpoint-state-badge state-${ep.state}`}
                      >
                        {ep.stateLabel}
                      </span>
                    </td>
                    <td>
                      {ep.activeStreams} {tr("流")} · {ep.activeCasesCount} /{" "}
                      {ep.boundCases.length} {tr("用例")}
                    </td>
                    <td>
                      {formatRate(ep.txBytesRate)}
                      <small style={{ display: "block" }}>
                        {ep.txFramesRate.toFixed(1)} {tr("次/s")}
                      </small>
                    </td>
                    <td>
                      {formatCount(ep.tx)}
                      <small style={{ display: "block" }}>
                        {formatBytes(ep.txBytes)}
                      </small>
                    </td>
                    <td>
                      {formatCount(ep.rx)}
                      <small style={{ display: "block" }}>
                        {formatBytes(ep.rxBytes)}
                      </small>
                    </td>
                    <td
                      style={
                        ep.errors > 0 || ep.reconnects > 0
                          ? {
                              color:
                                ep.errors > 0
                                  ? "var(--danger)"
                                  : "var(--rx-ink)",
                            }
                          : undefined
                      }
                    >
                      {ep.reconnects} / {ep.errors}
                    </td>
                    <td>
                      {ep.lastTxAgeMs !== undefined
                        ? `${(ep.lastTxAgeMs / 1000).toFixed(1)} s`
                        : "—"}
                    </td>
                    <td
                      className="max-w-64 truncate"
                      title={ep.latestMessage}
                      style={
                        ep.abnormal ? { color: "var(--danger)" } : undefined
                      }
                    >
                      {ep.latestMessage}
                    </td>
                    <td>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        aria-label={`${tr("配置通信地址")} ${ep.connection.name}`}
                        onClick={() => onEditConnection(ep.connection.id)}
                      >
                        <Settings2 size={14} />
                        {tr("配置")}
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
}
