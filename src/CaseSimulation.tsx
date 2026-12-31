import { translate as tr } from "./language";
import { useState, type ReactNode } from "react";
import {
  CalendarClock,
  ChevronDown,
  Clock,
  TrainFront,
  Activity,
  Save,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { CaseSignal, SendCase } from "./projectModel";
import type { CaseRun } from "./caseRunner";
import type { Field } from "./types";
import type { ScheduledCase } from "./multiCaseRunner";
import type { CaseSchedule, Fleet } from "./simulation";
import {
  localStamp,
  scheduleWindow,
  trainList,
  trainFields,
  stageAt,
} from "./simulation";
import FaultScenarioEditor from "./FaultScenarioEditor";

export function scheduleStamp(time: number) {
  return localStamp(time).replace("T", " ");
}

export function trainLabel(item: SendCase, defaultTrain?: string) {
  if (item.fleet) {
    try {
      const list = trainList(item.fleet);
      return `${list.length}${tr(" 列 · ")}${list.slice(0, 2).join(", ")}${list.length > 2 ? "…" : ""}`;
    } catch {
      return tr("车号待检查");
    }
  }
  return (
    item.variables?.train_id ||
    item.variables?.trainNumber ||
    item.trainNumber ||
    defaultTrain ||
    "—"
  );
}

function FleetFields({
  fleet,
  hasKafka,
  defaultPartition,
  trains,
  addresses,
  fields,
  change,
}: {
  fleet: Fleet;
  hasKafka: boolean;
  defaultPartition?: number;
  trains: string[];
  addresses: number;
  fields: Field[];
  change: (fleet: Fleet) => void;
}) {
  let list: string[] = [];
  let error = "";
  try {
    list = trainList(fleet);
    if (list.length * addresses > 100)
      error = tr("每个批量用例最多 100 个独立连接。");
  } catch (e) {
    error = (e as Error).message;
  }
  return (
    <>
      <div className="simulation-grid">
        <label className="simulation-wide">
          {tr("车号范围或清单")}
          <Input
            aria-label={tr("批量车号")}
            value={fleet.numbers}
            maxLength={2048}
            placeholder="0001-0030, 0101, 0103"
            onChange={(e) => change({ ...fleet, numbers: e.target.value })}
          />
        </label>
        <label>
          {tr("错峰间隔（毫秒）")}
          <Input
            aria-label={tr("错峰间隔")}
            type="number"
            min="0"
            max="60000"
            value={fleet.staggerMs}
            onChange={(e) =>
              change({ ...fleet, staggerMs: Number(e.target.value) })
            }
          />
        </label>
        {trains.length > 0 && (
          <Button
            variant="outline"
            type="button"
            onClick={() => change({ ...fleet, numbers: trains.join(", ") })}
          >
            {tr("使用项目车号")}
          </Button>
        )}
      </div>
      <div className="fleet-binding">
        <label>
          {tr("车号写入位置")}
          <select
            aria-label={tr("车号写入位置")}
            value={fleet.fieldId ?? ""}
            onChange={(e) =>
              change({ ...fleet, fieldId: e.target.value || undefined })
            }
          >
            <option value="">
              {tr("使用模板变量")} {"${trainNumber}"}
            </option>
            {trainFields(fields).map((f) => (
              <option key={f.id} value={f.id}>
                {tr("文本字段 ·")} {f.name}
              </option>
            ))}
          </select>
        </label>
        <span>
          {tr(
            "可直接选择单次输出、至少容纳四位车号的顶层文本字段。仅影响本用例。",
          )}
        </span>
      </div>
      {error ? (
        <p className="simulation-warning" role="alert">
          {error}
        </p>
      ) : (
        <div className="fleet-preview">
          <strong>
            {list.length} {tr("列车 ×")} {addresses} {tr("个地址，共")}{" "}
            {list.length * addresses} {tr("个连接")}
          </strong>
          <span>
            {tr("最后一列在")} {((list.length - 1) * fleet.staggerMs) / 1000}{" "}
            {tr("秒后启动")}
          </span>
          {hasKafka ? (
            <fieldset className="col-span-full min-w-0">
              <legend>{tr("按车号指定 Kafka 分区")}</legend>
              <p className="simulation-help">
                {tr("留空沿用用例默认分区。默认分区留空时自动分配。")}
              </p>
              <div className="grid max-h-60 grid-cols-[repeat(auto-fit,minmax(140px,1fr))] gap-3 overflow-y-auto p-1">
                {list.map((n) => (
                  <label key={n}>
                    {tr("车号")} {n}
                    <Input
                      aria-label={tr("Kafka 分区") + " " + n}
                      type="number"
                      min={0}
                      max={2147483647}
                      step={1}
                      placeholder={
                        defaultPartition === undefined
                          ? tr("自动")
                          : String(defaultPartition)
                      }
                      value={fleet.kafkaPartitions?.[n] ?? ""}
                      onChange={(e) => {
                        const kafkaPartitions = { ...fleet.kafkaPartitions };
                        if (e.target.value === "") delete kafkaPartitions[n];
                        else kafkaPartitions[n] = e.target.valueAsNumber;
                        change({ ...fleet, kafkaPartitions });
                      }}
                    />
                  </label>
                ))}
              </div>
            </fieldset>
          ) : (
            <div>
              {list.map((n) => (
                <code key={n}>{n}</code>
              ))}
            </div>
          )}
        </div>
      )}
      <p className="simulation-help">
        {tr("支持连续范围和逗号分隔的车号。车号会补齐四位，覆盖本用例的")}{" "}
        <code>{"${trainNumber}"}</code>
        {tr("。各车使用独立 TCP 客户端或 UDP 连接，本地端口需设为 0。")}
      </p>
    </>
  );
}

function ScheduleFields({
  schedule,
  now,
  reserved,
  change,
}: {
  schedule: CaseSchedule;
  now: number;
  reserved?: ScheduledCase;
  change: (v: CaseSchedule) => void;
}) {
  let next = "",
    issue = "";
  try {
    const window = reserved ?? scheduleWindow(schedule, now);
    next =
      scheduleStamp(window.startAt) +
      (window.stopAt ? tr(" 至 ") + scheduleStamp(window.stopAt) : "");
  } catch (e) {
    issue = (e as Error).message;
  }
  function newStart(value: string) {
    const shift = +new Date(value) - +new Date(schedule.start);
    change({
      ...schedule,
      start: value,
      end:
        schedule.end &&
        Number.isFinite(shift) &&
        Number.isFinite(Date.parse(schedule.end))
          ? localStamp(+new Date(schedule.end) + shift)
          : schedule.end,
    });
  }
  return (
    <>
      <div className="simulation-grid">
        <label>
          {tr("启动时间（本机）")}
          <Input
            aria-label={tr("定时启动时间")}
            type="datetime-local"
            step="1"
            value={schedule.start}
            onChange={(e) => newStart(e.target.value)}
          />
        </label>
        <label>
          {tr("重复方式")}
          <select
            aria-label={tr("定时重复方式")}
            value={schedule.repeat}
            onChange={(e) =>
              change({
                ...schedule,
                repeat: e.target.value as CaseSchedule["repeat"],
              })
            }
          >
            <option value="once">{tr("仅一次")}</option>
            <option value="daily">{tr("每天")}</option>
          </select>
        </label>
        <div className="schedule-end">
          <label className="simulation-check">
            <input
              type="checkbox"
              checked={schedule.end !== undefined}
              onChange={(e) =>
                change({
                  ...schedule,
                  end: e.target.checked
                    ? localStamp((Date.parse(schedule.start) || now) + 1800000)
                    : undefined,
                })
              }
            />
            {tr("自动停止")}
          </label>
          {schedule.end !== undefined ? (
            <Input
              aria-label={tr("定时停止时间")}
              type="datetime-local"
              step="1"
              value={schedule.end}
              onChange={(e) => change({ ...schedule, end: e.target.value })}
            />
          ) : (
            <span>{tr("按次数、场景或手动停止")}</span>
          )}
        </div>
      </div>
      {issue ? (
        <p className="simulation-warning" role="alert">
          {issue}
        </p>
      ) : (
        <div className="simulation-next">
          <Clock size={15} />
          {reserved ? tr("已预约") : tr("计划时间")} <strong>{next}</strong>
        </div>
      )}
      <p className="simulation-help">
        {!reserved &&
          tr(
            "保存后点击「启用定时」。「立即启动」仅执行一次，不使用预约的起止时间。",
          )}
        {tr("退出应用会取消预约，重新打开后需再次启用。")}
        {schedule.repeat === "daily" &&
          tr("每日任务按本地时间执行，上一轮仍在运行时跳过新一轮。")}
      </p>
    </>
  );
}

type Pane = "fleet" | "schedule" | "scenario";
export default function CaseSimulation({
  hasKafka = false,
  item,
  signals,
  trains,
  fields,
  onChange,
  locked,
  dirty,
  ready,
  onSave,
  now,
  reserved,
  run,
  preview,
}: {
  hasKafka?: boolean;
  preview: ReactNode;
  item: SendCase;
  signals: CaseSignal[];
  trains: string[];
  fields: Field[];
  onChange: (v: SendCase) => void;
  locked: boolean;
  dirty: boolean;
  ready: boolean;
  onSave: () => void;
  now: number;
  reserved?: ScheduledCase;
  run?: CaseRun;
}) {
  const [pane, setPane] = useState<Pane>();
  const json = item.jsonText !== undefined;
  const selected = json && pane !== "schedule" ? undefined : pane;
  const stage =
    item.scenario &&
    run?.lastElapsedMs !== undefined &&
    !dirty &&
    JSON.stringify(item.scenario) === JSON.stringify(run.item.scenario)
      ? stageAt(item.scenario, run.lastElapsedMs)
      : -1;
  const sections = [
    {
      key: "fleet",
      label: tr("多列车模拟"),
      active: item.fleet,
      icon: TrainFront,
      summary: item.fleet ? trainLabel(item).split(" · ")[0] : tr("单列"),
    },
    {
      key: "schedule",
      label: tr("定时任务"),
      active: item.schedule,
      icon: CalendarClock,
      summary: reserved
        ? tr("已预约")
        : item.schedule
          ? item.schedule.repeat === "daily"
            ? tr("每天")
            : tr("单次")
          : tr("手动"),
    },
    {
      key: "scenario",
      label: tr("故障场景"),
      active: item.scenario,
      icon: Activity,
      summary: item.scenario
        ? item.scenario.stages.length + tr(" 阶段")
        : tr("未配置"),
    },
  ] as const;
  return (
    <section
      className="panel case-simulation"
      aria-label={tr("用例模拟与定时")}
    >
      <div className="simulation-tabs">
        {sections
          .filter((tab) => !json || tab.key === "schedule")
          .map(({ key, label, icon: Icon, summary, active }) => (
            <button
              key={key}
              type="button"
              aria-expanded={selected === key}
              aria-controls={"simulation-" + key}
              data-configured={!!active}
              onClick={() => setPane(selected === key ? undefined : key)}
            >
              <Icon size={16} />
              <strong>{label}</strong>
              <span>{summary}</span>
              <ChevronDown size={14} />
            </button>
          ))}
      </div>
      {selected && (
        <div className="simulation-body" id={"simulation-" + selected}>
          <fieldset disabled={locked}>
            {selected === "fleet" && (
              <>
                <label className="simulation-check">
                  <input
                    type="checkbox"
                    checked={!!item.fleet}
                    onChange={(e) =>
                      onChange({
                        ...item,
                        fleet: e.target.checked
                          ? {
                              numbers:
                                trains.length > 1
                                  ? trains.join(", ")
                                  : "0001-0003",
                              staggerMs: 200,
                            }
                          : undefined,
                      })
                    }
                  />
                  {tr("批量模拟多列车")}
                </label>
                {item.fleet ? (
                  <FleetFields
                    fleet={item.fleet}
                    hasKafka={hasKafka}
                    defaultPartition={item.kafkaPartition}
                    trains={trains}
                    fields={fields}
                    addresses={item.connectionIds?.length ?? 1}
                    change={(fleet) => onChange({ ...item, fleet })}
                  />
                ) : (
                  <p className="simulation-help">
                    {tr(
                      "用一个用例模拟多列车。每列车按独立车号发送，可错峰启动和单独停止。",
                    )}
                  </p>
                )}
              </>
            )}
            {selected === "schedule" && (
              <>
                <label className="simulation-check">
                  <input
                    type="checkbox"
                    checked={!!item.schedule}
                    onChange={(e) =>
                      onChange({
                        ...item,
                        schedule: e.target.checked
                          ? { start: localStamp(now + 300000), repeat: "once" }
                          : undefined,
                      })
                    }
                  />
                  {tr("设置定时启动")}
                </label>
                {item.schedule ? (
                  <ScheduleFields
                    schedule={item.schedule}
                    reserved={reserved}
                    now={now}
                    change={(schedule) => onChange({ ...item, schedule })}
                  />
                ) : (
                  <p className="simulation-help">
                    {tr(
                      "按指定日期时间启动，可选择每天重复，并在指定时间自动停止。",
                    )}
                  </p>
                )}
              </>
            )}
            {selected === "scenario" && (
              <FaultScenarioEditor
                item={item}
                signals={signals}
                stage={stage}
                running={locked}
                onChange={onChange}
              />
            )}
          </fieldset>
          {selected === "scenario" && item.scenario && (
            <div className="scenario-preview">{preview}</div>
          )}
          {dirty && !locked && (
            <div className="simulation-footer">
              <span>{tr("同时保存本用例的其他修改")}</span>
              <Button disabled={!ready} onClick={onSave}>
                <Save size={14} />
                {tr("保存模拟配置")}
              </Button>
            </div>
          )}
        </div>
      )}
      {((reserved && selected !== "schedule") ||
        (stage >= 0 && item.scenario) ||
        (item.schedule && !dirty && !locked)) && (
        <div className="simulation-status" role="status">
          {reserved && selected !== "schedule" ? (
            <span>
              {tr("下次启动")}{" "}
              <strong>{scheduleStamp(reserved.startAt)}</strong>
            </span>
          ) : (
            item.schedule &&
            !dirty &&
            !locked && <span>{tr("定时未启用，点击「启用定时」预约")}</span>
          )}
          {stage >= 0 && item.scenario && (
            <span>
              {run?.fleetTrain ? run.fleetTrain + " · " : ""}
              {tr("最近发送阶段")}{" "}
              <strong>{item.scenario.stages[stage].name}</strong>
            </span>
          )}
        </div>
      )}
    </section>
  );
}
