import type { CaseSignal, SendCase } from "./projectModel";
import type { Connection, Field } from "./types";
import { numericKind } from "./signalGenerators";
import type { TimelineRule } from "./signalGenerators";

export type Fleet = {
  numbers: string;
  staggerMs: number;
  fieldId?: string;
  kafkaPartitions?: Record<string, number>;
};
export type CaseSchedule = {
  start: string;
  end?: string;
  repeat: "once" | "daily";
};
export type FaultStage = {
  name: string;
  durationMs: number;
  transition: "step" | "linear";
};
export type FaultScenario = {
  repeat: boolean;
  stages: FaultStage[];
  tracks: Record<string, string[]>;
};

const DAY = 86400000;
const MAX_SESSIONS = 100;
const integer = (n: number, min: number, max: number) =>
  Number.isSafeInteger(n) && n >= min && n <= max;
const record = (v: unknown) =>
  v !== null && typeof v === "object" && !Array.isArray(v);

// Expand only after checking the range. A case stores the editable expression, not N copies.
export function trainList(fleet: Fleet): string[] {
  if (
    !record(fleet) ||
    typeof fleet.numbers !== "string" ||
    fleet.numbers.length > 2048
  )
    throw new Error("批量车号配置无效。");
  if (
    fleet.fieldId !== undefined &&
    (typeof fleet.fieldId !== "string" || !fleet.fieldId)
  )
    throw new Error("批量车号字段无效。");
  const numbers = new Set<string>();
  for (const token of fleet.numbers
    .trim()
    .replace(/\s*[-–~～至]\s*/g, "-")
    .split(/[\s,，、;；]+/)) {
    const match = /^(\d{1,4})(?:-(\d{1,4}))?$/.exec(token);
    if (!match)
      throw new Error(
        "请输入 1–4 位车号，用逗号分隔或填写范围，如 0001-0030。",
      );
    const start = Number(match[1]);
    const end = Number(match[2] ?? match[1]);
    if (start > end) throw new Error("结束车号不能小于起始车号。");
    for (let n = start; n <= end; n++) {
      const id = String(n).padStart(4, "0");
      if (numbers.has(id))
        throw new Error("列车 " + id + " 重复，请检查车号范围。");
      numbers.add(id);
      if (numbers.size > MAX_SESSIONS)
        throw new Error("每个批量用例最多模拟 100 列车。");
    }
  }
  if (numbers.size < 2) throw new Error("批量模拟至少需要两列车。");
  if (!integer(fleet.staggerMs, 0, 60000))
    throw new Error("错峰间隔须为 0–60000 毫秒的整数。");
  const partitions = fleet.kafkaPartitions;
  if (partitions !== undefined) {
    if (
      !partitions ||
      typeof partitions !== "object" ||
      Array.isArray(partitions)
    )
      throw new Error("多车 Kafka 分区配置无效。");
    for (const [train, partition] of Object.entries(partitions)) {
      if (!/^\d{4}$/.test(train) || !integer(partition, 0, 2147483647))
        throw new Error(
          "车号须为四位数字，Kafka 分区须为 0 至 2147483647 的整数。",
        );
    }
  }
  return [...numbers];
}

// A constant, fixed-layout string can also be bound case-locally, without
// rewriting the project template or any of its other send cases.
export function trainFields(fields: Field[]): Field[] {
  return fields.filter(
    (f) =>
      f.enabled &&
      f.repeat === "1" &&
      !f.condition &&
      f.kind === "string" &&
      (f.size === null || f.size >= (f.encoding.startsWith("utf-16") ? 8 : 4)),
  );
}

export function validateFleetTargets(fleet: Fleet, targets: Connection[]) {
  const numbers = trainList(fleet);
  if (numbers.length * targets.length > MAX_SESSIONS)
    throw new Error("车数 × 地址数不能超过 100 个独立连接。");
  for (const c of targets) {
    if (!["tcp-client", "udp", "kafka"].includes(c.protocol))
      throw new Error("批量列车请使用 TCP 客户端、UDP 或 Kafka 地址。");
    if (c.protocol !== "kafka" && c.localPort !== 0)
      throw new Error(
        "请把「" + c.name + "」的本地绑定端口设为 0，供每列车独立分配。",
      );
  }
  return numbers;
}

export function trainCase(item: SendCase, trainNumber: string): SendCase {
  const variables = { ...item.variables };
  delete variables.trainNumber;
  const partition = item.fleet?.kafkaPartitions?.[trainNumber];
  return {
    ...item,
    ...(partition !== undefined ? { kafkaPartition: partition } : {}),
    variables,
    fleet: undefined,
    trainNumber,
  };
}

export function localStamp(value: number | Date): string {
  const d = new Date(value);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
}

function parseLocal(value: string) {
  if (
    typeof value !== "string" ||
    !/^[1-9]\d{3}-\d\d-\d\dT\d\d:\d\d(:\d\d)?$/.test(value)
  )
    throw new Error("请填写完整的本地日期和时间。");
  const d = new Date(value);
  if (
    !Number.isFinite(+d) ||
    localStamp(d) !== (value.length === 16 ? value + ":00" : value)
  )
    throw new Error("所选日期或本地时间无效。");
  return d;
}

export function scheduleWindow(schedule: CaseSchedule, after: number) {
  if (!record(schedule) || !["once", "daily"].includes(schedule.repeat))
    throw new Error("定时任务的重复方式无效。");
  const start = parseLocal(schedule.start);
  const end = schedule.end === undefined ? undefined : parseLocal(schedule.end);
  if (end && end <= start) throw new Error("自动停止时间必须晚于开始时间。");
  if (schedule.repeat === "daily") {
    const next = new Date(start);
    next.setDate(start.getDate() + 1);
    if (end && end >= next) throw new Error("每日任务须在次日启动前停止。");
    if (+start <= after) {
      // Advance by local calendar dates, not by 24 hours across DST changes.
      const today = new Date(after);
      const date = (d: Date) =>
        Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
      const shift = (date(today) - date(start)) / DAY;
      start.setDate(start.getDate() + shift);
      end?.setDate(end.getDate() + shift);
      if (+start <= after) {
        start.setDate(start.getDate() + 1);
        end?.setDate(end.getDate() + 1);
      }
    }
  } else if (+start <= after)
    throw new Error("单次启动时间已过，请选择未来时间。");
  return { startAt: +start, stopAt: end?.getTime() };
}

export function scenarioDuration(scenario: FaultScenario) {
  return scenario.stages.reduce((total, stage) => total + stage.durationMs, 0);
}

// Sample the last nominal frame in each stage so gradual recovery is visible.
// For ordinary generators preserve the original first-three-frame preview.
export function previewFrames(item: SendCase) {
  const { scenario, intervalMs, count } = item;
  if (!scenario) {
    return [0, 1, 2].map((iteration) => ({
      iteration,
      elapsedMs: iteration * intervalMs,
      label: "帧 " + iteration,
    }));
  }
  let end = 0;
  return scenario.stages.map((stage, index) => {
    end += stage.durationMs;
    const last = Math.ceil(end / intervalMs) - 1;
    const iteration = count ? Math.min(count - 1, last) : last;
    return {
      iteration,
      elapsedMs: iteration * intervalMs,
      label: `${index + 1}. ${stage.name}`,
    };
  });
}

export function stageAt(scenario: FaultScenario, elapsedMs: number) {
  let time = scenario.repeat
    ? elapsedMs % scenarioDuration(scenario)
    : elapsedMs;
  return scenario.stages.findIndex((stage) => (time -= stage.durationMs) < 0);
}

export function validateSimulation(item: SendCase) {
  if (
    item.jsonText !== undefined &&
    (item.fleet !== undefined || item.scenario !== undefined)
  )
    throw new Error("多列车和故障场景需要使用报文结构 / 信号模式。");
  const fleet = item.fleet;
  const trains = fleet === undefined ? [] : trainList(fleet);
  if (trains.length * (item.connectionIds?.length ?? 1) > MAX_SESSIONS)
    throw new Error("车数 × 地址数不能超过 100 个独立连接。");
  if (item.schedule !== undefined) {
    // A saved one-shot may be in the past. Only arming it checks against now.
    const window = scheduleWindow(item.schedule, -Infinity);
    if (
      window.stopAt &&
      fleet &&
      window.startAt + fleet.staggerMs * (trains.length - 1) >= window.stopAt
    )
      throw new Error(
        "停止时间早于最后一列车启动，请延长任务时间或缩短错峰间隔。",
      );
  }
  const scenario = item.scenario;
  if (scenario === undefined) return;
  if (
    !record(scenario) ||
    typeof scenario.repeat !== "boolean" ||
    !Array.isArray(scenario.stages) ||
    !integer(scenario.stages.length, 1, 64) ||
    !record(scenario.tracks)
  )
    throw new Error("故障场景需包含 1–64 个阶段。");
  for (const [i, stage] of scenario.stages.entries()) {
    if (
      !record(stage) ||
      typeof stage.name !== "string" ||
      !stage.name.trim() ||
      stage.name.length > 60 ||
      !["step", "linear"].includes(stage.transition) ||
      (i === 0 && stage.transition !== "step")
    )
      throw new Error(`阶段 ${i + 1} 名称或变化方式无效，首阶段应为阶跃。`);
    if (!integer(stage.durationMs, item.intervalMs, DAY))
      throw new Error(
        `「${stage.name}」时长需为整数毫秒，且不能短于发送间隔。`,
      );
  }
  if (scenarioDuration(scenario) > DAY)
    throw new Error("故障场景单轮时长不能超过 24 小时。");
  const tracks = Object.entries(scenario.tracks);
  if (!tracks.length) throw new Error("请先为故障场景添加至少一个信号。");
  if (tracks.length + Object.keys(item.generators ?? {}).length > 128)
    throw new Error("场景信号和其他动态信号合计不能超过 128 个。");
  for (const [key, values] of tracks) {
    if (
      !Object.hasOwn(item.signals, key) ||
      Object.hasOwn(item.generators ?? {}, key)
    )
      throw new Error("场景信号必须是已选择的常量信号，请检查 " + key + "。");
    if (
      !Array.isArray(values) ||
      values.length !== scenario.stages.length ||
      !values.every(
        (value) =>
          typeof value === "string" &&
          value.trim().length &&
          value.length <= 128,
      )
    )
      throw new Error("请填写每个阶段的信号值，检查 " + key + "。");
  }
  if (
    item.count &&
    (item.count - 1) * item.intervalMs <
      scenarioDuration(scenario) - scenario.stages.at(-1)!.durationMs
  )
    throw new Error("发送次数不足以到达最后一个阶段，请增加次数或设为 0。");
  if (item.schedule?.end) {
    const window = scheduleWindow(item.schedule, -Infinity);
    const lastStart =
      window.startAt + (fleet ? fleet.staggerMs * (trains.length - 1) : 0);
    const lastStageBegins =
      scenarioDuration(scenario) - scenario.stages.at(-1)!.durationMs;
    const firstLastStageFrame =
      Math.ceil(lastStageBegins / item.intervalMs) * item.intervalMs;
    if (lastStart + firstLastStageFrame >= window.stopAt!)
      throw new Error("定时窗口不足以让所有列车进入最后阶段，请延长任务时间。");
  }
}

// Validate every stage before sending, including stages that are only reached later.
export function scenarioRules(
  scenario: FaultScenario,
  byKey: Map<string, CaseSignal>,
  intervalMs: number,
) {
  const rules: Record<string, TimelineRule> = {};
  for (const [key, values] of Object.entries(scenario.tracks)) {
    const signal = byKey.get(key);
    const kind = signal && numericKind(signal);
    if (!signal || !kind)
      throw new Error("场景信号不存在或不是数值信号：" + key);
    rules[key] = {
      mode: "timeline",
      repeat: scenario.repeat,
      intervalMs,
      stages: scenario.stages.map((stage, index) => {
        const value = values[index].trim();
        let valid: boolean;
        if (kind === "bool") valid = value === "0" || value === "1";
        else if (kind.startsWith("f")) {
          valid =
            /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value) &&
            Number.isFinite(
              kind === "f32" ? Math.fround(Number(value)) : Number(value),
            );
        } else {
          const bits = BigInt(kind.slice(1));
          const signed = kind.startsWith("i");
          const bound = 1n << (signed ? bits - 1n : bits);
          valid =
            /^-?\d+$/.test(value) &&
            BigInt(value) >= (signed ? -bound : 0n) &&
            BigInt(value) < bound;
        }
        if (!valid)
          throw new Error(
            `阶段「${stage.name}」的「${signal.name}」超出 ${kind} 范围或格式不正确。`,
          );
        return {
          durationMs: stage.durationMs,
          linear: stage.transition === "linear" && kind !== "bool",
          value,
        };
      }),
    };
  }
  return rules;
}

// Keep references aligned through point-table replacement, deletion and deselection.
export function remapScenario(
  scenario: FaultScenario | undefined,
  keys: Map<string, string>,
) {
  if (!scenario) return;
  const tracks = Object.fromEntries(
    Object.entries(scenario.tracks).flatMap(([key, values]) => {
      const next = keys.get(key);
      return next ? [[next, values]] : [];
    }),
  );
  return Object.keys(tracks).length ? { ...scenario, tracks } : undefined;
}
