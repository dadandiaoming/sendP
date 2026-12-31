import { generatorLabel } from "./signalGenerators";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { CaseRun } from "./caseRunner";
import { isCaseActive, targetKey, targetName } from "./caseRunner";
import type { CaseSignal, SendCase } from "./projectModel";
import { caseConnectionIds } from "./projectModel";
import type { Connection } from "./types";
import {
  decodeSignalTrace,
  isNumericSignal,
  SIGNAL_TRACE_WINDOW_MS,
  traceDomain,
  traceGapMs,
  traceSegments,
} from "./signalTrace";
import type { SignalPoint } from "./signalTrace";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export type ChartCase = {
  key: string;
  item: SendCase;
  run?: CaseRun;
  signals: CaseSignal[];
};
const time = (timestamp: number) =>
  new Date(timestamp).toLocaleTimeString("zh-CN", { hour12: false }) +
  "." +
  String(Math.floor(timestamp % 1000)).padStart(3, "0");
const number = (value: number) =>
  Math.abs(value) >= 1e7 || (value !== 0 && Math.abs(value) < 0.001)
    ? value.toExponential(3)
    : new Intl.NumberFormat("zh-CN", { maximumSignificantDigits: 7 }).format(
        value,
      );

export default function CaseSignalCharts({
  cases,
  selectedKey,
  onSelect,
  connections,
  now,
  addressId,
  onAddressChange,
  caseActions,
  caseContext,
}: {
  cases: ChartCase[];
  selectedKey: string;
  onSelect: (key: string) => void;
  connections: Connection[];
  now: number;
  addressId?: string;
  onAddressChange?: (id: string) => void;
  caseActions?: ReactNode;
  caseContext?: ReactNode;
}) {
  const selected = cases.find((item) => item.key === selectedKey);
  const run = selected?.run;
  const [address, setAddress] = useState("");
  const [search, setSearch] = useState("");
  const [inspectedAt, setInspectedAt] = useState<number | null>(null);
  const [hoveredAt, setHoveredAt] = useState<number | null>(null);
  const [showPicker, setShowPicker] = useState(false);
  const [windowMs, setWindowMs] = useState(0);
  const targets = run?.targets ?? (run ? [run] : []);
  const target =
    targets.find((target) => targetKey(target) === (addressId ?? address)) ??
    targets[0];
  const available = useMemo(
    () =>
      (target
        ? [...target.signalIndex.values()]
        : (selected?.signals ?? [])
      ).filter(isNumericSignal),
    [target?.signalIndex, selected?.signals],
  );
  const byKey = useMemo(
    () => new Map(available.map((s) => [s.key, s])),
    [available],
  );
  const preferred = available.filter((s) =>
    Object.hasOwn((target?.item ?? selected?.item)?.signals ?? {}, s.key),
  );
  const [keys, setKeys] = useState<string[]>(() =>
    (preferred.length ? preferred : available).slice(0, 4).map((s) => s.key),
  );
  const selectionVersion = `${selected?.key}/${target?.id ?? "new"}/${available.length}/${available[0]?.table?.source.id ?? "builtin"}`;
  useEffect(() => {
    setKeys(
      (preferred.length ? preferred : available).slice(0, 4).map((s) => s.key),
    );
    setInspectedAt(null);
    setHoveredAt(null);
    setSearch("");
  }, [selectionVersion]);
  useEffect(() => {
    setAddress("");
    setInspectedAt(null);
    setHoveredAt(null);
  }, [selectedKey]);
  const history = target?.signalHistory;
  const revision = history?.revision ?? 0;
  const plotted = useMemo(
    () =>
      keys.flatMap((key) => {
        const signal = byKey.get(key);
        return signal
          ? [{ signal, points: decodeSignalTrace(history, signal) }]
          : [];
      }),
    [keys, byKey, history, revision],
  );
  const frames = history?.frames ?? [];
  const intervalMs =
    target?.item.intervalMs ?? selected?.item.intervalMs ?? 500;
  const gapMs = useMemo(
    () => traceGapMs(history?.frames ?? [], intervalMs),
    [history, revision, intervalMs],
  );
  const lastTime = Math.max(
    target?.startedAt ?? 0,
    target && isCaseActive(target)
      ? now
      : (frames.at(-1)?.timestamp ?? target?.endedAt ?? now),
  );
  const fitDuration = Math.max(
    200,
    Math.min(1000, target?.item.intervalMs ?? 500),
    lastTime - (frames[0]?.timestamp ?? lastTime),
  );
  const padding = windowMs === 0 ? Math.max(50, fitDuration * 0.05) : 0;
  const end = lastTime + (target && !isCaseActive(target) ? padding : 0);
  const start =
    end -
    (windowMs || Math.min(SIGNAL_TRACE_WINDOW_MS, fitDuration + padding * 2));
  const visibleFrames = frames.filter(
    (frame) => frame.timestamp >= start && frame.timestamp <= end,
  );
  const activeAt = hoveredAt ?? inspectedAt;
  const selectedIndex =
    activeAt === null
      ? visibleFrames.length - 1
      : nearestIndex(visibleFrames, activeAt);
  const inspected = visibleFrames[selectedIndex]?.timestamp;
  const matches = useMemo(() => {
    const query = search.trim().toLowerCase();
    return available.filter(
      (s) =>
        !query ||
        `${s.name} ${s.description} ${s.key}`.toLowerCase().includes(query),
    );
  }, [available, search]);
  const addresses = targets.length
    ? targets.map((t) => ({ id: targetKey(t), name: targetName(t) }))
    : connections.filter(
        (c) => selected && caseConnectionIds(selected.item).includes(c.id),
      );
  const observed =
    (target && targetKey(target)) ||
    addressId ||
    address ||
    addresses[0]?.id ||
    "";

  const casePicker = (
    <label>
      选择用例
      <Select
        value={selected?.key ?? "none"}
        onValueChange={(v) => onSelect(v === "none" ? "" : v)}
      >
        <SelectTrigger aria-label="图表用例">
          <SelectValue placeholder="请选择用例" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="none">请选择用例</SelectItem>
          {cases.map((c) => (
            <SelectItem key={c.key} value={c.key}>
              {c.item.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </label>
  );
  return (
    <section
      className="panel case-signal-charts"
      aria-label="用例信号发送值图表"
    >
      <div className="signal-charts-heading">
        <div>
          <h2>实际信号与曲线</h2>
          <p>
            选择用例和目标地址查看实际发送值；悬浮曲线查看对应时刻，勾选信号可切换观察内容。
          </p>
        </div>
        <span className="trace-source-badge">实际发送采样</span>
      </div>
      {caseActions && (
        <div className="trace-case-context">
          {caseContext}
          <div className="trace-case-action-row">
            {casePicker}
            <div className="trace-case-actions">{caseActions}</div>
          </div>
        </div>
      )}
      <div className="signal-chart-controls">
        {!caseActions && casePicker}
        <label>
          {selected?.item.fleet
            ? "观察列车与地址"
            : caseActions
              ? "观察地址（仅切换曲线）"
              : "目标地址"}
          <Select
            disabled={!selected || !addresses.length}
            value={observed}
            onValueChange={(v) => {
              if (onAddressChange) onAddressChange(v);
              else setAddress(v);
              setInspectedAt(null);
              setHoveredAt(null);
            }}
          >
            <SelectTrigger aria-label="图表目标地址">
              <SelectValue
                placeholder={addresses.length ? "选择地址" : "尚无发送地址"}
              />
            </SelectTrigger>
            <SelectContent>
              {addresses.map((c) => (
                <SelectItem key={c.id} value={c.id}>
                  {c.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </label>
        <label>
          时间范围
          <Select
            value={String(windowMs)}
            onValueChange={(v) => {
              setWindowMs(Number(v));
              setInspectedAt(null);
              setHoveredAt(null);
            }}
          >
            <SelectTrigger aria-label="图表时间范围">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="0">适配采样</SelectItem>
              <SelectItem value="10000">最近 10 秒</SelectItem>
              <SelectItem value="30000">最近 30 秒</SelectItem>
              <SelectItem value="60000">最近 60 秒</SelectItem>
            </SelectContent>
          </Select>
        </label>
        <Button
          variant="outline"
          disabled={!selected || !available.length}
          aria-expanded={showPicker}
          onClick={() => setShowPicker(!showPicker)}
        >
          选择观察信号 · {keys.length} / 8
        </Button>
        <span className="trace-time-label">
          {visibleFrames.length} 个采样 · {windowMs ? "最近" : "适配"}{" "}
          {number((end - start) / 1000)} 秒
        </span>
      </div>
      {showPicker && selected && (
        <div className="trace-signal-picker">
          <div>
            <Input
              aria-label="搜索图表信号"
              placeholder="搜索信号名称、VID 或字段"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <span>可选择未覆盖的默认信号；最多同时展示 8 个。</span>
          </div>
          <div className="trace-signal-options">
            {matches.slice(0, 30).map((signal) => (
              <label key={signal.key}>
                <input
                  type="checkbox"
                  aria-label={`绘制 ${signal.name} ${signal.key}`}
                  checked={keys.includes(signal.key)}
                  disabled={!keys.includes(signal.key) && keys.length >= 8}
                  onChange={(e) => {
                    setKeys((old) =>
                      e.target.checked
                        ? [...old, signal.key]
                        : old.filter((key) => key !== signal.key),
                    );
                    setInspectedAt(null);
                  }}
                />
                <span>
                  {signal.name}
                  <small>{signal.description}</small>
                </span>
              </label>
            ))}
          </div>
          {matches.length > 30 && (
            <p className="help-text">
              匹配 {matches.length.toLocaleString()} 个信号，显示前 30
              个，请输入名称或 VID 缩小范围。
            </p>
          )}
        </div>
      )}
      {!selected ? (
        <div className="trace-empty">
          <strong>先选择一个发送用例</strong>
          <p>
            勾选上方用例，或通过“选择用例”查看它在各目标地址实际发送的信号值。
          </p>
        </div>
      ) : !available.length ? (
        <div className="trace-empty">
          <strong>暂无可绘制的数值信号</strong>
          <p>
            信号表加载后可选择数值或布尔信号。字符串、HEX
            字节及超出安全整数范围的值使用信号值表查看。
          </p>
        </div>
      ) : !keys.length ? (
        <div className="trace-empty">
          <strong>选择需要观察的信号</strong>
          <button onClick={() => setShowPicker(true)}>选择观察信号</button>
        </div>
      ) : (
        <>
          {!visibleFrames.length && (
            <div className="trace-status" role="status">
              {run
                ? history?.truncated
                  ? "该地址的较早采样已被缓存淘汰，重新运行后可继续观察。"
                  : "该地址当前时间范围内没有 TX 采样，请启动或等待实际发送。"
                : "此用例尚未执行。启动后会绘制实际值，不使用配置值模拟曲线。"}
            </div>
          )}
          <div className="signal-chart-grid">
            {plotted.map(({ signal, points }) => (
              <SignalPlot
                key={`${selectionVersion}/${signal.key}`}
                signal={signal}
                points={points.filter(
                  (p) => p.timestamp >= start && p.timestamp <= end,
                )}
                start={start}
                end={end}
                gapMs={gapMs}
                inspected={inspected}
                inspect={setHoveredAt}
                configured={generatorLabel(
                  target?.item ?? selected.item,
                  signal.key,
                  signal.defaultValue,
                )}
              />
            ))}
          </div>
          {visibleFrames.length > 0 && (
            <div className="trace-inspector">
              <label>
                查看发送时刻
                <input
                  aria-label="信号图表采样时刻"
                  type="range"
                  min="0"
                  max={visibleFrames.length - 1}
                  value={Math.max(0, selectedIndex)}
                  aria-valuetext={
                    inspected === undefined ? "尚无采样" : time(inspected)
                  }
                  onChange={(e) =>
                    setInspectedAt(
                      visibleFrames[Number(e.target.value)].timestamp,
                    )
                  }
                />
              </label>
              <time>{inspected === undefined ? "—" : time(inspected)}</time>
              <button
                disabled={inspectedAt === null}
                onClick={() => setInspectedAt(null)}
              >
                跟随最新
              </button>
            </div>
          )}
          <details className="trace-samples">
            <summary>采样明细 · 最近 30 条</summary>
            <div className="console-table-scroll">
              <table className="console-table">
                <thead>
                  <tr>
                    <th>实际发送时间</th>
                    {plotted.map(({ signal }) => (
                      <th key={signal.key}>{signal.name}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {[...visibleFrames]
                    .reverse()
                    .slice(0, 30)
                    .map((frame) => (
                      <tr key={frame.id}>
                        <td>{time(frame.timestamp)}</td>
                        {plotted.map(({ signal, points }) => (
                          <td className="mono" key={signal.key}>
                            {points.find((p) => p.timestamp === frame.timestamp)
                              ?.display ?? "—"}
                          </td>
                        ))}
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </details>
        </>
      )}
      <p className="trace-footnote">
        每个地址每 100 ms 保留最后一帧，最多 600
        帧；快速变化可能被采样省略。布尔值使用阶梯线，缺失或不可解码的值留空，不延伸到未发送的时间。
        {history?.truncated && " 部分较早采样已因缓存上限淘汰。"}
        重启用例会清空该次采样；记录不跨应用重启保存。
      </p>
    </section>
  );
}

function nearestIndex(points: { timestamp: number }[], timestamp: number) {
  let selected = 0;
  for (let index = 1; index < points.length; index++)
    if (
      Math.abs(points[index].timestamp - timestamp) <
      Math.abs(points[selected].timestamp - timestamp)
    )
      selected = index;
  return selected;
}

function SignalPlot({
  signal,
  points,
  start,
  end,
  gapMs,
  inspected,
  inspect,
  configured,
}: {
  signal: CaseSignal;
  points: SignalPoint[];
  start: number;
  end: number;
  gapMs: number;
  inspected?: number;
  inspect: (timestamp: number | null) => void;
  configured: string;
}) {
  const svg = useRef<SVGSVGElement>(null);
  const [width, setWidth] = useState(640);
  const [hover, setHover] = useState<{
    x: number;
    y: number;
    width: number;
  } | null>(null);
  useEffect(() => {
    if (!svg.current || typeof ResizeObserver === "undefined") return;
    const resize = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width)
        setWidth(Math.max(280, Math.round(entry.contentRect.width)));
    });
    resize.observe(svg.current);
    return () => resize.disconnect();
  }, []);
  const boolean = signal.kind === "BOOLEAN1";
  const baseline = Number(signal.defaultValue);
  const rawDomain = traceDomain(points, boolean, baseline);
  const domain = {
    ...rawDomain,
    min: /^(?:u\d|UNSIGNED)/.test(signal.kind)
      ? Math.max(0, rawDomain.min)
      : rawDomain.min,
  };
  const left = 76,
    right = width - 20,
    top = 18,
    bottom = 162;
  const x = (timestamp: number) =>
    left + ((timestamp - start) / Math.max(1, end - start)) * (right - left);
  const scale = Math.max(1, Math.abs(domain.min), Math.abs(domain.max));
  const y = (value: number) =>
    bottom -
    ((value / scale - domain.min / scale) /
      (domain.max / scale - domain.min / scale)) *
      (bottom - top);
  const segments = traceSegments(points, gapMs);
  const path = segments
    .map((segment) =>
      segment
        .map((point, index) =>
          index === 0
            ? `M${x(point.timestamp)},${y(point.value!)}`
            : boolean
              ? `H${x(point.timestamp)}V${y(point.value!)}`
              : `L${x(point.timestamp)},${y(point.value!)}`,
        )
        .join(" "),
    )
    .join(" ");
  const point =
    inspected === undefined
      ? points.at(-1)
      : points.find((point) => point.timestamp === inspected);
  const latest = points.at(-1);
  const values = points.flatMap((p) => (p.value === null ? [] : [p.value]));
  const plotLabel = `${signal.name} ${boolean ? "布尔阶梯图" : "实际值时序图"}`;
  return (
    <figure className={`signal-plot ${boolean ? "boolean-plot" : ""}`}>
      <figcaption>
        <div>
          <strong>{signal.name}</strong>
          <span>{signal.pma?.id ?? signal.kind}</span>
          {signal.pma?.description && (
            <small className="trace-description">
              {signal.pma.description}
            </small>
          )}
        </div>
        <div className="trace-latest">
          <small>最近实际值</small>
          <b>{latest?.display ?? "—"}</b>
        </div>
      </figcaption>
      <div
        className="trace-plot-area"
        onPointerLeave={() => {
          setHover(null);
          inspect(null);
        }}
      >
        <svg
          ref={svg}
          className="signal-plot-svg"
          viewBox={`0 0 ${width} 194`}
          role="img"
          aria-label={plotLabel}
          onPointerMove={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const matrix = e.currentTarget.getScreenCTM();
            if (!matrix) return;
            const position = new DOMPoint(e.clientX, e.clientY).matrixTransform(
              matrix.inverse(),
            );
            if (
              position.x < left - 4 ||
              position.x > right + 4 ||
              position.y < top - 4 ||
              position.y > bottom + 4
            ) {
              setHover(null);
              inspect(null);
              return;
            }
            setHover({
              x: e.clientX - rect.left,
              y: e.clientY - rect.top,
              width: rect.width,
            });
            inspect(
              start +
                Math.max(0, Math.min(1, (position.x - left) / (right - left))) *
                  (end - start),
            );
          }}
        >
          <title>{`${plotLabel}；最近实际值 ${latest?.display ?? "尚无数据"}`}</title>
          {[domain.max, domain.min / 2 + domain.max / 2, domain.min].map(
            (tick, index) => (
              <g key={index}>
                <line
                  className="trace-grid-line"
                  x1={left}
                  x2={right}
                  y1={y(tick)}
                  y2={y(tick)}
                />
                <text
                  className="trace-axis"
                  x={left - 9}
                  y={y(tick) + 4}
                  textAnchor="end"
                >
                  {number(tick)}
                </text>
              </g>
            ),
          )}
          {Number.isFinite(baseline) &&
            Math.abs(baseline) <= Number.MAX_SAFE_INTEGER && (
              <line
                className="trace-default-line"
                x1={left}
                x2={right}
                y1={y(baseline)}
                y2={y(baseline)}
              />
            )}
          <path className="trace-value-line" d={path} />
          {segments
            .filter((s) => s.length === 1)
            .map((s) => (
              <circle
                className="trace-value-dot"
                key={s[0].timestamp}
                cx={x(s[0].timestamp)}
                cy={y(s[0].value!)}
                r="3"
              />
            ))}
          {point && point.value !== null && (
            <g>
              <line
                className="trace-cursor-line"
                x1={x(point.timestamp)}
                x2={x(point.timestamp)}
                y1={top}
                y2={bottom}
              />
              <circle
                className="trace-cursor-dot"
                cx={x(point.timestamp)}
                cy={y(point.value)}
                r="4"
              />
            </g>
          )}
          <text className="trace-axis" x={left} y="186">
            −{number((end - start) / 1000)} 秒
          </text>
          <text
            className="trace-axis"
            x={(left + right) / 2}
            y="186"
            textAnchor="middle"
          >
            −{number((end - start) / 2000)} 秒
          </text>
          <text className="trace-axis" x={right} y="186" textAnchor="end">
            {time(end)}
          </text>
          {!values.length && (
            <text
              className="trace-empty-label"
              x={(left + right) / 2}
              y="92"
              textAnchor="middle"
            >
              {points.length
                ? "暂无可绘制数值，请查看采样明细"
                : "等待实际发送"}
            </text>
          )}
        </svg>
        {hover && point && (
          <div
            className="trace-hover-tooltip"
            role="tooltip"
            style={{
              left: Math.max(8, Math.min(hover.x + 12, hover.width - 188)),
              top: Math.max(4, hover.y - 88),
            }}
          >
            <strong>{signal.name}</strong>
            <time>{time(point.timestamp)}</time>
            <span>
              采样值 <b>{point.display}</b>
            </span>
          </div>
        )}
      </div>
      <div className="trace-value-info">
        <span>
          <i className="trace-solid" />
          采样值 <b>{point?.display ?? "—"}</b>
        </span>
        <span>
          <i className="trace-dashed" />
          默认 <b>{signal.defaultValue}</b>
        </span>
        <span>
          执行配置 <b>{configured}</b>
        </span>
      </div>
      <div className="trace-range">
        <span>{point ? time(point.timestamp) : "尚无采样"}</span>
        <span>
          {values.length
            ? `最小 ${number(Math.min(...values))} · 最大 ${number(Math.max(...values))}`
            : "—"}
        </span>
      </div>
    </figure>
  );
}
