import { translate as tr } from "./language";
import { useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Plus, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CONDUCTOR_PALETTE, conductorTint } from "./conductor";
import type { CaseSignal, SendCase } from "./projectModel";
import { isBooleanSignal, numericKind } from "./signalGenerators";
import { scenarioDuration } from "./simulation";
import type { FaultScenario, FaultStage } from "./simulation";

function initialScenario(item: SendCase): FaultScenario {
  const frames = item.count >= 3 ? Math.floor(item.count / 3) : 0;
  const durationMs = Math.max(
    item.intervalMs,
    frames ? Math.min(10000, frames * item.intervalMs) : 5000,
  );
  return {
    repeat: false,
    stages: ["正常", "故障", "恢复"].map((name) => ({
      name,
      durationMs,
      transition: "step",
    })),
    tracks: {},
  };
}

function addSignal(item: SendCase, signal: CaseSignal) {
  const scenario = item.scenario!;
  const key = signal.key;
  const raw = item.signals[key] ?? signal.defaultValue;
  let baseline = raw.trim() && Number.isFinite(Number(raw)) ? raw.trim() : "0";
  if (/^0x[\da-f]+$/i.test(baseline)) baseline = BigInt(baseline).toString();
  if (isBooleanSignal(signal)) baseline = Number(baseline) === 1 ? "1" : "0";
  const values = scenario.stages.map((_, index) =>
    index === 1 && scenario.stages.length === 3
      ? Number(baseline) === 0
        ? "1"
        : "0"
      : baseline,
  );
  return {
    ...item,
    signals: { ...item.signals, [key]: baseline },
    scenario: { ...scenario, tracks: { ...scenario.tracks, [key]: values } },
  };
}

export function reorderStages(scenario: FaultScenario, order: number[]) {
  return {
    ...scenario,
    stages: order.map((n, i) =>
      i === 0
        ? { ...scenario.stages[n], transition: "step" as const }
        : scenario.stages[n],
    ),
    tracks: Object.fromEntries(
      Object.entries(scenario.tracks).map(([key, values]) => [
        key,
        order.map((n) => values[n]),
      ]),
    ),
  };
}

export default function FaultScenarioEditor({
  item,
  signals,
  stage,
  running,
  onChange,
}: {
  running: boolean;
  item: SendCase;
  signals: CaseSignal[];
  stage: number;
  onChange: (v: SendCase) => void;
}) {
  const [filter, setFilter] = useState("");
  const [picked, setPicked] = useState("");
  const [focused, setFocused] = useState(0);
  const table = useRef<HTMLTableElement>(null);
  const scenario = item.scenario;
  const highlighted = running && stage >= 0 ? stage : focused;
  const byKey = useMemo(
    () => new Map(signals.map((s) => [s.key, s])),
    [signals],
  );
  const candidates = useMemo(() => {
    const search = filter.trim().toLowerCase();
    const available = (s: CaseSignal) =>
      !item.generators?.[s.key] &&
      !scenario?.tracks[s.key] &&
      numericKind(s) &&
      (!search ||
        (s.name + " " + s.description + " " + s.key + " " + (s.pma?.id ?? ""))
          .toLowerCase()
          .includes(search));
    const found = Object.keys(item.signals)
      .map((k) => byKey.get(k))
      .filter((s): s is CaseSignal => !!s && !!available(s))
      .slice(0, 60);
    for (const signal of signals) {
      if (found.length >= 60) break;
      if (!Object.hasOwn(item.signals, signal.key) && available(signal))
        found.push(signal);
    }
    return found;
  }, [signals, byKey, item.signals, item.generators, scenario?.tracks, filter]);
  const choice = candidates.find((s) => s.key === picked) ?? candidates[0];
  const toggle = (
    <label className="simulation-check">
      <input
        type="checkbox"
        checked={!!scenario}
        onChange={(e) => {
          setFocused(0);
          onChange({
            ...item,
            scenario: e.target.checked ? initialScenario(item) : undefined,
          });
        }}
      />
      {tr("按阶段模拟故障")}
    </label>
  );
  if (!scenario)
    return (
      <>
        {toggle}
        <p className="simulation-help">
          {tr(
            "编排正常、故障和恢复阶段。多个信号在同一帧内联动，可按阶段切换或线性变化。",
          )}
        </p>
      </>
    );
  const { stages, tracks } = scenario;
  const duration = scenarioDuration(scenario);
  const keys = Object.keys(tracks);
  const order = stages.map((_, i) => i);
  const patch = (change: Partial<FaultScenario>) =>
    onChange({ ...item, scenario: { ...scenario, ...change } });
  const changeStage = (index: number, change: Partial<FaultStage>) => {
    patch({
      stages: stages.map((s, i) => (i === index ? { ...s, ...change } : s)),
    });
  };
  const selectRow = (i: number) => {
    setFocused(i);
    requestAnimationFrame(() => {
      const row = table.current?.tBodies[0]?.rows[i];
      const view = table.current?.parentElement;
      if (!row || !view) return;
      const rect = row.getBoundingClientRect();
      const viewport = view.getBoundingClientRect();
      const top = viewport.top + (table.current?.tHead?.offsetHeight ?? 0);
      if (rect.top < top) view.scrollTop -= top - rect.top;
      else if (rect.bottom > viewport.bottom)
        view.scrollTop += rect.bottom - viewport.bottom;
    });
  };
  const move = (i: number, d: number) => {
    [order[i], order[i + d]] = [order[i + d], order[i]];
    patch(reorderStages(scenario, order));
    selectRow(i + d);
  };
  const addStage = () => {
    patch({
      stages: [
        ...stages,
        {
          name: "阶段 " + (stages.length + 1),
          durationMs: Math.max(item.intervalMs, 5000),
          transition: "step",
        },
      ],
      tracks: Object.fromEntries(
        keys.map((k) => [k, [...tracks[k], tracks[k].at(-1)!]]),
      ),
    });
    selectRow(stages.length);
  };
  const color = (i: number) => CONDUCTOR_PALETTE[i % CONDUCTOR_PALETTE.length];
  const seconds = (t: number) => Number((t / 1000).toFixed(3)) + " s";
  let start = 0;
  return (
    <>
      <div className="scenario-toolbar">
        {toggle}
        <label className="simulation-check">
          <input
            type="checkbox"
            checked={scenario.repeat}
            onChange={(e) => patch({ repeat: e.target.checked })}
          />
          {tr("循环场景")}
        </label>
        <span>
          {stages.length} {tr("个阶段 ·")} {keys.length} {tr("个信号 · 每轮")}{" "}
          {seconds(duration)}
        </span>
      </div>
      <div className="scenario-timeline" aria-label={tr("故障时间轴")}>
        {stages.map((s, i) => {
          const begin = start;
          start += s.durationMs;
          return (
            <button
              type="button"
              title={s.name + " · " + seconds(begin) + " – " + seconds(start)}
              style={{
                flexGrow: Math.max(0, s.durationMs),
                backgroundColor: conductorTint(
                  color(i),
                  i === highlighted ? 0.21 : 0.1,
                ),
              }}
              key={i}
              aria-label={"定位阶段 " + (i + 1) + " " + s.name}
              aria-pressed={i === highlighted}
              onClick={() => selectRow(i)}
            >
              <strong>
                {i + 1}. {s.name}
              </strong>
              <span>
                {seconds(begin)} – {seconds(start)}
                {stage === i ? tr(" · 最近发送") : ""}
              </span>
            </button>
          );
        })}
      </div>
      <div className="scenario-pick">
        <Input
          aria-label={tr("搜索场景信号")}
          value={filter}
          placeholder={tr("搜索信号名称或 VID")}
          onChange={(e) => {
            setFilter(e.target.value);
            setPicked("");
          }}
        />
        <select
          aria-label={tr("场景信号")}
          value={choice?.key ?? ""}
          onChange={(e) => setPicked(e.target.value)}
        >
          {!choice && <option value="">{tr("暂无可添加的信号")}</option>}
          {candidates.map((signal) => (
            <option key={signal.key} value={signal.key}>
              {signal.name} · {signal.pma?.id ?? signal.kind}
              {Object.hasOwn(item.signals, signal.key) ? tr("（已选）") : ""}
            </option>
          ))}
        </select>
        <Button
          variant="outline"
          disabled={
            !choice ||
            keys.length + Object.keys(item.generators ?? {}).length >= 128
          }
          onClick={() => {
            if (choice) {
              onChange(addSignal(item, choice));
              setPicked("");
              setFilter("");
            }
          }}
        >
          <Plus size={14} />
          {tr("加入场景")}
        </Button>
        <Button
          variant="outline"
          onClick={addStage}
          disabled={stages.length >= 64}
        >
          <Plus size={14} />
          {tr("增加阶段")}
        </Button>
      </div>
      <div className="scenario-scroll">
        <table className="console-table scenario-table" ref={table}>
          <thead>
            <tr>
              <th>{tr("阶段名称")}</th>
              <th>{tr("时长（ms）")}</th>
              <th>{tr("变化方式")}</th>
              {keys.map((k) => (
                <th key={k}>
                  <div className="track-heading">
                    <span title={byKey.get(k)?.description}>
                      {byKey.get(k)?.name ?? k}
                    </span>
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label={"移除场景信号 " + k}
                      onClick={() => {
                        const next = { ...tracks };
                        delete next[k];
                        patch({ tracks: next });
                      }}
                    >
                      <X size={14} />
                    </Button>
                  </div>
                  <small>{byKey.get(k)?.pma?.id ?? byKey.get(k)?.kind}</small>
                </th>
              ))}
              <th>{tr("调整阶段")}</th>
            </tr>
          </thead>
          <tbody>
            {stages.map((s, i) => (
              <tr
                key={i}
                onFocus={() => setFocused(i)}
                style={
                  i === highlighted
                    ? { background: conductorTint(color(i), 0.09) }
                    : undefined
                }
              >
                <td>
                  <Input
                    maxLength={60}
                    aria-label={"阶段 " + (i + 1) + " 名称"}
                    value={s.name}
                    onChange={(e) => changeStage(i, { name: e.target.value })}
                  />
                </td>
                <td>
                  <Input
                    type="number"
                    min={item.intervalMs}
                    max={86400000}
                    aria-label={"阶段 " + (i + 1) + " 时长"}
                    value={s.durationMs}
                    onChange={(e) =>
                      changeStage(i, { durationMs: Number(e.target.value) })
                    }
                  />
                </td>
                <td>
                  <select
                    aria-label={"阶段 " + (i + 1) + " 变化方式"}
                    disabled={!i}
                    value={s.transition}
                    onChange={(e) =>
                      changeStage(i, {
                        transition: e.target.value as FaultStage["transition"],
                      })
                    }
                  >
                    <option value="step">{tr("阶跃")}</option>
                    <option value="linear">{tr("线性")}</option>
                  </select>
                </td>
                {keys.map((k) => {
                  const signal = byKey.get(k);
                  const label = `阶段 ${i + 1} · ${signal?.name ?? k} · ${k}`;
                  const setValue = (value: string) =>
                    patch({
                      tracks: {
                        ...tracks,
                        [k]: tracks[k].map((old, j) => (j === i ? value : old)),
                      },
                    });
                  return (
                    <td key={k}>
                      {signal && isBooleanSignal(signal) ? (
                        <select
                          aria-label={label}
                          value={tracks[k][i]}
                          onChange={(e) => setValue(e.target.value)}
                        >
                          <option value="0">0</option>
                          <option value="1">1</option>
                        </select>
                      ) : (
                        <Input
                          aria-label={label}
                          maxLength={128}
                          value={tracks[k][i]}
                          onChange={(e) => setValue(e.target.value)}
                        />
                      )}
                    </td>
                  );
                })}
                <td>
                  <div className="row">
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      aria-label={"上移阶段 " + (i + 1)}
                      disabled={i === 0}
                      onClick={() => move(i, -1)}
                    >
                      <ArrowUp />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      aria-label={"下移阶段 " + (i + 1)}
                      disabled={i === stages.length - 1}
                      onClick={() => move(i, 1)}
                    >
                      <ArrowDown />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      aria-label={"删除阶段 " + (i + 1)}
                      disabled={stages.length === 1}
                      onClick={() => {
                        patch(
                          reorderStages(
                            scenario,
                            order.filter((n) => n !== i),
                          ),
                        );
                        setFocused(Math.max(0, i - 1));
                      }}
                    >
                      <Trash2 />
                    </Button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!keys.length && (
        <p className="simulation-warning">
          {tr(
            "请先加入信号。候选列表优先显示已勾选的常量信号，最多显示 60 条，可搜索全表。",
          )}
        </p>
      )}
      <p className="simulation-help">
        {tr(
          "线性阶段从上阶段值逐渐变化到目标值，布尔位始终直接切换。移除场景信号会恢复用例中的常量值。每列车、每个地址从首次发送开始独立计时。",
        )}
      </p>
      <div className="scenario-toolbar">
        <span>
          {scenario.repeat ? tr("循环运行") : tr("一轮后停止")} ·{" "}
          {item.count
            ? `发送上限 ${item.count} 次，先到先停`
            : tr("不限制次数")}{" "}
          {tr("· 间隔")} {item.intervalMs} ms
        </span>
        {item.count > 0 && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => onChange({ ...item, count: 0 })}
          >
            {tr("取消次数限制")}
          </Button>
        )}
      </div>
    </>
  );
}
