import { translate as tr, locale } from "./language";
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
import type { SignalHistory, SignalPoint } from "./signalTrace";
import { CONDUCTOR_PALETTE } from "./conductor";
import { ChevronDown } from "lucide-react";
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
  new Date(timestamp).toLocaleTimeString(locale(), { hour12: false }) +
  "." +
  String(Math.floor(timestamp % 1000)).padStart(3, "0");
const number = (value: number) =>
  Math.abs(value) >= 1e7 || (value !== 0 && Math.abs(value) < 0.001)
    ? value.toExponential(3)
    : new Intl.NumberFormat(locale(), { maximumSignificantDigits: 7 }).format(
        value,
      );

type PlotSeries = {
  id: string;
  name: string;
  color: string;
  points: SignalPoint[];
  configured: string;
};

type TargetView = {
  id: string;
  name: string;
  color: string;
  target: CaseRun;
  history?: SignalHistory;
  frames: NonNullable<CaseRun["signalHistory"]>["frames"];
  revision: number;
};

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
  initialTargetKeys,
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
  initialTargetKeys?: string[];
}) {
  const selected = cases.find((item) => item.key === selectedKey);
  const run = selected?.run;
  const [address, setAddress] = useState("");
  const [selectedTargetIds, setSelectedTargetIds] = useState<string[]>(
    () => initialTargetKeys ?? [],
  );
  const [search, setSearch] = useState("");
  const [targetSearch, setTargetSearch] = useState("");
  const [inspectedAt, setInspectedAt] = useState<number | null>(null);
  const [hoveredAt, setHoveredAt] = useState<number | null>(null);
  const [showPicker, setShowPicker] = useState(false);
  const [showTargetPicker, setShowTargetPicker] = useState(false);
  const [windowMs, setWindowMs] = useState(0);
  const emittedAddress = useRef<string | undefined>(undefined);
  const previousAddressId = useRef<string | undefined>(addressId);
  const targets = run?.targets ?? (run ? [run] : []);
  const targetIds = targets.map(targetKey);
  const targetIdsSignature = targetIds.join("\u0001");
  const validSelected = selectedTargetIds.filter((id) =>
    targetIds.includes(id),
  );
  const fallbackTargetId =
    (addressId && targetIds.includes(addressId) ? addressId : undefined) ??
    (address && targetIds.includes(address) ? address : undefined) ??
    targetIds[0];
  const activeTargetIds = validSelected.length
    ? validSelected
    : fallbackTargetId
      ? [fallbackTargetId]
      : [];
  const selectedIdsSignature = activeTargetIds.join("\u0001");
  const selectedTargets = targets.filter((target) =>
    activeTargetIds.includes(targetKey(target)),
  );
  const target = selectedTargets[0];
  const multiTarget = targets.length > 1;
  const views: TargetView[] = selectedTargets.map((item) => {
    const id = targetKey(item);
    const index = targetIds.indexOf(id);
    return {
      id,
      name: targetName(item),
      color: CONDUCTOR_PALETTE[Math.max(0, index) % CONDUCTOR_PALETTE.length],
      target: item,
      history: item.signalHistory,
      frames: item.signalHistory?.frames ?? [],
      revision: item.signalHistory?.revision ?? 0,
    };
  });
  const viewsSignature = views
    .map((view) => `${view.id}:${view.revision}`)
    .join("|");
  const available = useMemo(() => {
    const source = selectedTargets.length
      ? selectedTargets.flatMap((item) => [...item.signalIndex.values()])
      : (selected?.signals ?? []);
    const seen = new Set<string>();
    const result: CaseSignal[] = [];
    for (const signal of source) {
      if (seen.has(signal.key) || !isNumericSignal(signal)) continue;
      seen.add(signal.key);
      result.push(signal);
    }
    return result;
  }, [selectedIdsSignature, selected?.key, selected?.signals]);
  const byKey = useMemo(
    () => new Map(available.map((s) => [s.key, s])),
    [available],
  );
  const configSource = target?.item ?? selected?.item;
  const preferred = available.filter((s) =>
    Object.hasOwn(configSource?.signals ?? {}, s.key),
  );
  const [keys, setKeys] = useState<string[]>(() =>
    (preferred.length ? preferred : available).slice(0, 4).map((s) => s.key),
  );
  const selectionVersion = `${selected?.key}/${available.length}/${available[0]?.table?.source.id ?? "builtin"}`;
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
    setSelectedTargetIds(initialTargetKeys ?? []);
    previousAddressId.current = addressId;
    emittedAddress.current = undefined;
    setInspectedAt(null);
    setHoveredAt(null);
    setSearch("");
    setTargetSearch("");
    setShowTargetPicker(false);
  }, [selectedKey]);
  useEffect(() => {
    if (addressId === previousAddressId.current) return;
    previousAddressId.current = addressId;
    if (addressId && addressId === emittedAddress.current) {
      emittedAddress.current = undefined;
      return;
    }
    emittedAddress.current = undefined;
    setSelectedTargetIds(addressId ? [addressId] : []);
    setInspectedAt(null);
    setHoveredAt(null);
  }, [addressId]);
  const plotted = useMemo(
    () =>
      keys.flatMap((key) => {
        const signal = byKey.get(key);
        if (!signal) return [];
        const series: PlotSeries[] = views.map((view) => ({
          id: view.id,
          name: view.name,
          color: view.color,
          points: decodeSignalTrace(view.history, signal),
          configured: generatorLabel(
            view.target.item,
            signal.key,
            signal.defaultValue,
          ),
        }));
        return [{ signal, series }];
      }),
    [keys, byKey, viewsSignature],
  );
  const intervalMs =
    target?.item.intervalMs ?? selected?.item.intervalMs ?? 500;
  const gapMs = useMemo(
    () =>
      views.length
        ? Math.max(...views.map((view) => traceGapMs(view.frames, intervalMs)))
        : traceGapMs([], intervalMs),
    [viewsSignature, intervalMs],
  );
  const activeSelected = views.some((view) => isCaseActive(view.target));
  const lastTime = views.length
    ? Math.max(
        ...views.map((view) =>
          Math.max(
            view.target.startedAt ?? 0,
            isCaseActive(view.target)
              ? now
              : (view.frames.at(-1)?.timestamp ?? view.target.endedAt ?? now),
          ),
        ),
      )
    : now;
  const firstFrameTimes = views.flatMap((view) =>
    view.frames.length ? [view.frames[0].timestamp] : [],
  );
  const firstSampled = firstFrameTimes.length
    ? Math.min(...firstFrameTimes)
    : lastTime;
  const fitDuration = Math.max(
    200,
    Math.min(1000, intervalMs),
    lastTime - firstSampled,
  );
  const padding = windowMs === 0 ? Math.max(50, fitDuration * 0.05) : 0;
  const end = lastTime + (views.length && !activeSelected ? padding : 0);
  const start =
    end -
    (windowMs || Math.min(SIGNAL_TRACE_WINDOW_MS, fitDuration + padding * 2));
  const timeline = useMemo(() => {
    const timestamps = new Set<number>();
    for (const view of views)
      for (const frame of view.frames)
        if (frame.timestamp >= start && frame.timestamp <= end)
          timestamps.add(frame.timestamp);
    return [...timestamps].sort((a, b) => a - b);
  }, [viewsSignature, start, end]);
  const visibleFrameRows = useMemo(
    () =>
      views
        .flatMap((view) =>
          view.frames
            .filter(
              (frame) => frame.timestamp >= start && frame.timestamp <= end,
            )
            .map((frame) => ({
              targetId: view.id,
              targetName: view.name,
              frame,
            })),
        )
        .sort((a, b) => b.frame.timestamp - a.frame.timestamp),
    [viewsSignature, start, end],
  );
  const activeAt = hoveredAt ?? inspectedAt;
  const selectedIndex =
    activeAt === null
      ? timeline.length - 1
      : nearestTimestampIndex(timeline, activeAt);
  const inspected = timeline[selectedIndex];
  const truncated = views.some((view) => view.history?.truncated);
  const matches = useMemo(() => {
    const query = search.trim().toLowerCase();
    return available.filter(
      (s) =>
        !query ||
        `${s.name} ${s.description} ${s.key}`.toLowerCase().includes(query),
    );
  }, [available, search]);
  const targetQuery = targetSearch.trim().toLowerCase();
  const filteredTargets = targets.filter((item) => {
    if (!targetQuery) return true;
    return (
      targetName(item).toLowerCase().includes(targetQuery) ||
      (item.fleetTrain ?? "").toLowerCase().includes(targetQuery) ||
      item.connection.name.toLowerCase().includes(targetQuery)
    );
  });
  const targetColor = new Map(
    targets.map((item, index) => [
      targetKey(item),
      CONDUCTOR_PALETTE[index % CONDUCTOR_PALETTE.length],
    ]),
  );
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

  function commitTargets(nextIds: string[]) {
    const next = targetIds.filter((id) => nextIds.includes(id));
    const resolved = next.length ? next : targetIds.slice(0, 1);
    if (!resolved.length) return;
    setSelectedTargetIds(resolved);
    setInspectedAt(null);
    setHoveredAt(null);
    const primary = resolved[0];
    if (onAddressChange) {
      if (addressId !== primary) {
        emittedAddress.current = primary;
        onAddressChange(primary);
      }
    } else setAddress(primary);
  }
  function toggleTarget(id: string, checked: boolean) {
    const next = checked
      ? targetIds.filter(
          (item) => activeTargetIds.includes(item) || item === id,
        )
      : activeTargetIds.filter((item) => item !== id);
    if (!next.length) return;
    commitTargets(next);
  }
  function selectFilteredTargets() {
    commitTargets(
      targetIds.filter((id) =>
        filteredTargets.some((item) => targetKey(item) === id),
      ),
    );
  }

  const casePicker = (
    <label>
      {tr("选择用例")}
      <Select
        value={selected?.key ?? "none"}
        onValueChange={(v) => onSelect(v === "none" ? "" : v)}
      >
        <SelectTrigger aria-label={tr("图表用例")}>
          <SelectValue placeholder={tr("请选择用例")} />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="none">{tr("请选择用例")}</SelectItem>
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
      aria-label={tr("用例信号发送值图表")}
    >
      <div className="signal-charts-heading">
        <div>
          <h2>{tr("实际信号与曲线")}</h2>
          <p>
            {tr(
              "选择用例、列车或地址查看实际发送值；可同时勾选多列车叠加对比，悬浮曲线查看对应时刻，勾选信号可切换观察内容。",
            )}
          </p>
        </div>
        <span className="trace-source-badge">{tr("实际发送采样")}</span>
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
        {multiTarget ? (
          <div className="trace-target-control">
            <span>
              {selected?.item.fleet
                ? tr("观察列车与地址（可多选）")
                : tr("观察地址（可多选）")}
            </span>
            <Button
              type="button"
              variant="outline"
              className="trace-target-toggle"
              aria-label={tr("图表目标地址")}
              aria-expanded={showTargetPicker}
              onClick={() => setShowTargetPicker((value) => !value)}
            >
              <span>
                {tr("选择观察目标 ·")} {activeTargetIds.length} /{" "}
                {targets.length}
              </span>
              <ChevronDown size={14} />
            </Button>
          </div>
        ) : (
          <label>
            {selected?.item.fleet
              ? tr("观察列车与地址")
              : caseActions
                ? tr("观察地址（仅切换曲线）")
                : tr("目标地址")}
            <Select
              disabled={!selected || !addresses.length}
              value={observed}
              onValueChange={(v) => {
                if (onAddressChange) onAddressChange(v);
                else setAddress(v);
                setSelectedTargetIds([v]);
                setInspectedAt(null);
                setHoveredAt(null);
              }}
            >
              <SelectTrigger aria-label={tr("图表目标地址")}>
                <SelectValue
                  placeholder={
                    addresses.length ? tr("选择地址") : tr("尚无发送地址")
                  }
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
        )}
        <label>
          {tr("时间范围")}
          <Select
            value={String(windowMs)}
            onValueChange={(v) => {
              setWindowMs(Number(v));
              setInspectedAt(null);
              setHoveredAt(null);
            }}
          >
            <SelectTrigger aria-label={tr("图表时间范围")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="0">{tr("适配采样")}</SelectItem>
              <SelectItem value="10000">{tr("最近 10 秒")}</SelectItem>
              <SelectItem value="30000">{tr("最近 30 秒")}</SelectItem>
              <SelectItem value="60000">{tr("最近 60 秒")}</SelectItem>
            </SelectContent>
          </Select>
        </label>
        <Button
          variant="outline"
          disabled={!selected || !available.length}
          aria-expanded={showPicker}
          onClick={() => setShowPicker(!showPicker)}
        >
          {tr("选择观察信号 ·")} {keys.length} / 8
        </Button>
        <span className="trace-time-label">
          {`${visibleFrameRows.length}${tr(" 个采样")}${views.length > 1 ? ` · ${views.length}${tr(" 个目标叠加")}` : ""} · ${windowMs ? tr("最近") : tr("适配")} ${number((end - start) / 1000)} ${tr("秒")}`}
        </span>
      </div>
      {showTargetPicker && multiTarget && (
        <div className="trace-target-picker">
          <div className="trace-target-picker-tools">
            <Input
              aria-label={tr("搜索观察列车或地址")}
              placeholder={tr("搜索车号或地址")}
              value={targetSearch}
              onChange={(e) => setTargetSearch(e.target.value)}
            />
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!filteredTargets.length}
              onClick={selectFilteredTargets}
            >
              {tr("全选当前")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={activeTargetIds.length <= 1}
              onClick={() => commitTargets(activeTargetIds.slice(0, 1))}
            >
              {tr("只保留首个")}
            </Button>
            <span>
              {tr("已选")} {activeTargetIds.length} / {targets.length}{" "}
              {tr("个，可同时勾选多列车或地址叠加对比。")}
            </span>
          </div>
          {filteredTargets.length ? (
            <div className="trace-target-options">
              {filteredTargets.map((item) => {
                const id = targetKey(item);
                const checked = activeTargetIds.includes(id);
                return (
                  <label key={id}>
                    <input
                      type="checkbox"
                      aria-label={`观察 ${targetName(item)}`}
                      checked={checked}
                      disabled={checked && activeTargetIds.length === 1}
                      onChange={(e) =>
                        toggleTarget(id, e.currentTarget.checked)
                      }
                    />
                    <i
                      className="trace-target-swatch"
                      style={{
                        background: targetColor.get(id) ?? CONDUCTOR_PALETTE[0],
                      }}
                    />
                    <span>{targetName(item)}</span>
                  </label>
                );
              })}
            </div>
          ) : (
            <p className="help-text">{tr("没有匹配的列车或地址。")}</p>
          )}
        </div>
      )}
      {showPicker && selected && (
        <div className="trace-signal-picker">
          <div>
            <Input
              aria-label={tr("搜索图表信号")}
              placeholder={tr("搜索信号名称、VID 或字段")}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <span>{tr("可选择未覆盖的默认信号；最多同时展示 8 个。")}</span>
          </div>
          <div className="trace-signal-options">
            {matches.slice(0, 30).map((signal) => (
              <label key={signal.key}>
                <input
                  type="checkbox"
                  aria-label={`${tr("绘制 ")}${signal.name} ${signal.key}`}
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
              {tr("匹配")} {matches.length.toLocaleString()}{" "}
              {tr("个信号，显示前 30 个，请输入名称或 VID 缩小范围。")}
            </p>
          )}
        </div>
      )}
      {!selected ? (
        <div className="trace-empty">
          <strong>{tr("先选择一个发送用例")}</strong>
          <p>
            {tr(
              "勾选上方用例，或通过“选择用例”查看它在各目标地址实际发送的信号值。",
            )}
          </p>
        </div>
      ) : !available.length ? (
        <div className="trace-empty">
          <strong>{tr("暂无可绘制的数值信号")}</strong>
          <p>
            {tr(
              "信号表加载后可选择数值或布尔信号。字符串、HEX 字节及超出安全整数范围的值使用信号值表查看。",
            )}
          </p>
        </div>
      ) : !keys.length ? (
        <div className="trace-empty">
          <strong>{tr("选择需要观察的信号")}</strong>
          <button onClick={() => setShowPicker(true)}>
            {tr("选择观察信号")}
          </button>
        </div>
      ) : (
        <>
          {!visibleFrameRows.length && (
            <div className="trace-status" role="status">
              {views.length
                ? truncated
                  ? views.length > 1
                    ? tr(
                        "部分所选目标的较早采样已被缓存淘汰，重新运行后可继续观察。",
                      )
                    : tr("该地址的较早采样已被缓存淘汰，重新运行后可继续观察。")
                  : views.length > 1
                    ? tr(
                        "所选目标当前时间范围内没有 TX 采样，请启动或等待实际发送。",
                      )
                    : tr(
                        "该地址当前时间范围内没有 TX 采样，请启动或等待实际发送。",
                      )
                : tr(
                    "此用例尚未执行。启动后会绘制实际值，不使用配置值模拟曲线。",
                  )}
            </div>
          )}
          <div className="signal-chart-grid">
            {plotted.map(({ signal, series }) => (
              <SignalPlot
                key={`${selectionVersion}/${selectedIdsSignature}/${signal.key}`}
                signal={signal}
                series={series.map((item) => ({
                  ...item,
                  points: item.points.filter(
                    (point) =>
                      point.timestamp >= start && point.timestamp <= end,
                  ),
                }))}
                start={start}
                end={end}
                gapMs={gapMs}
                inspected={inspected}
                inspect={setHoveredAt}
              />
            ))}
          </div>
          {timeline.length > 0 && (
            <div className="trace-inspector">
              <label>
                {tr("查看发送时刻")}
                <input
                  aria-label={tr("信号图表采样时刻")}
                  type="range"
                  min="0"
                  max={timeline.length - 1}
                  value={Math.max(0, selectedIndex)}
                  aria-valuetext={
                    inspected === undefined ? tr("尚无采样") : time(inspected)
                  }
                  onChange={(e) =>
                    setInspectedAt(timeline[Number(e.target.value)])
                  }
                />
              </label>
              <time>{inspected === undefined ? "—" : time(inspected)}</time>
              <button
                disabled={inspectedAt === null}
                onClick={() => setInspectedAt(null)}
              >
                {tr("跟随最新")}
              </button>
            </div>
          )}
          <details className="trace-samples">
            <summary>{tr("采样明细 · 最近 30 条")}</summary>
            <div className="console-table-scroll">
              <table className="console-table">
                <thead>
                  <tr>
                    <th>{tr("实际发送时间")}</th>
                    {multiTarget && <th>{tr("列车 / 地址")}</th>}
                    {plotted.map(({ signal }) => (
                      <th key={signal.key}>{signal.name}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {visibleFrameRows.slice(0, 30).map((row) => (
                    <tr key={`${row.targetId}/${row.frame.id}`}>
                      <td>{time(row.frame.timestamp)}</td>
                      {multiTarget && <td>{row.targetName}</td>}
                      {plotted.map(({ signal, series }) => (
                        <td className="mono" key={signal.key}>
                          {series
                            .find((item) => item.id === row.targetId)
                            ?.points.find(
                              (point) =>
                                point.timestamp === row.frame.timestamp,
                            )?.display ?? "—"}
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
        {tr(
          "每个地址每 100 ms 保留最后一帧，最多 600 帧；快速变化可能被采样省略。布尔值使用阶梯线，缺失或不可解码的值留空，不延伸到未发送的时间。",
        )}
        {truncated && tr(" 部分较早采样已因缓存上限淘汰。")}
        {tr("重启用例会清空该次采样；记录不跨应用重启保存。")}
      </p>
    </section>
  );
}

function nearestTimestampIndex(timestamps: number[], timestamp: number) {
  let selected = 0;
  for (let index = 1; index < timestamps.length; index++)
    if (
      Math.abs(timestamps[index] - timestamp) <
      Math.abs(timestamps[selected] - timestamp)
    )
      selected = index;
  return selected;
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
  series,
  start,
  end,
  gapMs,
  inspected,
  inspect,
}: {
  signal: CaseSignal;
  series: PlotSeries[];
  start: number;
  end: number;
  gapMs: number;
  inspected?: number;
  inspect: (timestamp: number | null) => void;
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
  const multi = series.length > 1;
  const boolean = signal.kind === "BOOLEAN1";
  const baseline = Number(signal.defaultValue);
  const allPoints = series.flatMap((item) => item.points);
  const rawDomain = traceDomain(allPoints, boolean, baseline);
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
  const renderedSeries = series.map((item) => {
    const segments = traceSegments(item.points, gapMs);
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
    return { ...item, segments, path };
  });
  const nearestPoint = (points: SignalPoint[]) => {
    if (!points.length) return undefined;
    if (inspected === undefined) return points.at(-1);
    const exact = points.find((point) => point.timestamp === inspected);
    return exact ?? points[nearestIndex(points, inspected)];
  };
  const activeSeries = renderedSeries.map((item) => ({
    ...item,
    point: nearestPoint(item.points),
    latest: item.points.at(-1),
  }));
  const single = activeSeries[0];
  const configured = [...new Set(series.map((item) => item.configured))].join(
    " / ",
  );
  const values = allPoints.flatMap((point) =>
    point.value === null ? [] : [point.value],
  );
  const plotLabel = `${signal.name} ${boolean ? tr("布尔阶梯图") : tr("实际值时序图")}`;
  const title =
    activeSeries.length > 1
      ? `${plotLabel}；${activeSeries
          .map(
            (item) =>
              `${item.name} ${tr("最近实际值")} ${item.latest?.display ?? tr("尚无数据")}`,
          )
          .join("，")}`
      : `${plotLabel} · ${tr("最近实际值")} ${single?.latest?.display ?? tr("尚无数据")}`;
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
        {multi ? (
          <div className="trace-latest trace-latest-multi">
            <small>{`${tr("最近实际值")} · ${series.length}${tr(" 个目标")}`}</small>
            <div className="trace-latest-list">
              {activeSeries.map((item) => (
                <span key={item.id}>
                  <i style={{ background: item.color }} />
                  {item.name}
                  <b>{item.latest?.display ?? "—"}</b>
                </span>
              ))}
            </div>
          </div>
        ) : (
          <div className="trace-latest">
            <small>{tr("最近实际值")}</small>
            <b>{single?.latest?.display ?? "—"}</b>
          </div>
        )}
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
          aria-label={
            multi
              ? `${plotLabel}，叠加 ${series.length}${tr(" 个目标")}`
              : plotLabel
          }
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
          <title>{title}</title>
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
          {renderedSeries.map((item) => (
            <g key={item.id}>
              <path
                className="trace-value-line"
                style={multi ? { stroke: item.color } : undefined}
                d={item.path}
              />
              {item.segments
                .filter((segment) => segment.length === 1)
                .map((segment) => (
                  <circle
                    className="trace-value-dot"
                    key={segment[0].timestamp}
                    cx={x(segment[0].timestamp)}
                    cy={y(segment[0].value!)}
                    r="3"
                    style={multi ? { fill: item.color } : undefined}
                  />
                ))}
            </g>
          ))}
          {inspected !== undefined &&
            activeSeries.some(
              (item) => item.point && item.point.value !== null,
            ) && (
              <line
                className="trace-cursor-line"
                x1={x(inspected)}
                x2={x(inspected)}
                y1={top}
                y2={bottom}
              />
            )}
          {activeSeries.map(
            (item) =>
              item.point &&
              item.point.value !== null && (
                <circle
                  key={item.id}
                  className="trace-cursor-dot"
                  cx={x(item.point.timestamp)}
                  cy={y(item.point.value)}
                  r="4"
                  style={multi ? { stroke: item.color } : undefined}
                />
              ),
          )}
          <text className="trace-axis" x={left} y="186">
            −{number((end - start) / 1000)} {tr("秒")}
          </text>
          <text
            className="trace-axis"
            x={(left + right) / 2}
            y="186"
            textAnchor="middle"
          >
            −{number((end - start) / 2000)} {tr("秒")}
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
              {allPoints.length
                ? tr("暂无可绘制数值，请查看采样明细")
                : tr("等待实际发送")}
            </text>
          )}
        </svg>
        {hover && activeSeries.some((item) => item.point) && (
          <div
            className={`trace-hover-tooltip${multi ? " multi" : ""}`}
            role="tooltip"
            style={{
              left: Math.max(
                8,
                Math.min(hover.x + 12, hover.width - (multi ? 244 : 188)),
              ),
              top: Math.max(4, hover.y - (multi ? 118 : 88)),
            }}
          >
            {multi ? (
              <>
                <strong>{signal.name}</strong>
                <time>{inspected === undefined ? "—" : time(inspected)}</time>
                {activeSeries.map((item) => (
                  <span className="trace-tooltip-series" key={item.id}>
                    <i style={{ background: item.color }} />
                    {item.name} <b>{item.point?.display ?? "—"}</b>
                  </span>
                ))}
              </>
            ) : (
              <>
                <strong>{signal.name}</strong>
                <time>
                  {single?.point ? time(single.point.timestamp) : "—"}
                </time>
                <span>
                  {tr("采样值")} <b>{single?.point?.display ?? "—"}</b>
                </span>
              </>
            )}
          </div>
        )}
      </div>
      <div className="trace-value-info">
        {multi ? (
          activeSeries.map((item) => (
            <span key={item.id}>
              <i
                className="trace-solid"
                style={{ borderTopColor: item.color }}
              />
              {item.name} <b>{item.point?.display ?? "—"}</b>
            </span>
          ))
        ) : (
          <span>
            <i className="trace-solid" />
            {tr("采样值")} <b>{single?.point?.display ?? "—"}</b>
          </span>
        )}
        <span>
          <i className="trace-dashed" />
          {tr("默认")} <b>{signal.defaultValue}</b>
        </span>
        <span>
          {tr("执行配置")} <b>{configured}</b>
        </span>
      </div>
      <div className="trace-range">
        <span>
          {single?.point ? time(single.point.timestamp) : tr("尚无采样")}
        </span>
        <span>
          {values.length
            ? `${tr("最小")} ${number(Math.min(...values))} · ${tr("最大")} ${number(Math.max(...values))}`
            : "—"}
        </span>
      </div>
    </figure>
  );
}
