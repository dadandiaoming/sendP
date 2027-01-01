import { assertTemplateMode } from "./types";
import type { PointTable } from "./pointTables";
import { validateJsonMessage } from "./jsonMessages";
import {
  generatorTarget,
  isBooleanSignal,
  numericKind,
  validateGenerator,
} from "./signalGenerators";
import type { SignalGenerator, GeneratorTarget } from "./signalGenerators";
import type {
  Connection,
  Field,
  Packet,
  Payload,
  Template,
  Workspace,
} from "./types";
import {
  defaultPayload,
  defaultSignalValue,
  payloadBytes,
  setSignalValue,
  signalValue,
} from "./pma8tSignals";
import type { Pma8tSignal } from "./pma8tSignals";
import type { TestSuite } from "./testSuite";
import { validateTestSuites } from "./testSuite";
import type { CaseSchedule, FaultScenario, Fleet } from "./simulation";
import {
  scenarioRules,
  trainList,
  trainCase,
  trainFields,
  validateSimulation,
} from "./simulation";

export type SendCase = {
  variables?: Record<string, string>;
  jsonText?: string;
  id: string;
  name: string;
  connectionId: string;
  connectionIds?: string[];
  kafkaPartition?: number;
  intervalMs: number;
  count: number;
  signals: Record<string, string>;
  trainNumber?: string;
  fleet?: Fleet;
  schedule?: CaseSchedule;
  scenario?: FaultScenario;
  generators?: Record<string, SignalGenerator>;
  generatorOffsetMinutes?: number;
};
export type Project = {
  id: string;
  name: string;
  description: string;
  templateId: string;
  connectionIds: string[];
  cases: SendCase[];
  suites?: TestSuite[];
  configured?: boolean;
  trainNumbers?: string[];
};
export type CaseSignal = {
  key: string;
  name: string;
  description: string;
  system: string;
  kind: string;
  defaultValue: string;
  pma?: Pma8tSignal;
  field?: Field;
  table?: PointTable;
};
export const caseKey = (projectId: string, caseId: string) =>
  `${projectId}/${caseId}`;
export const caseConnectionIds = (item: SendCase) =>
  item.connectionIds ?? (item.connectionId ? [item.connectionId] : []);
export function newProject(ws: Workspace): Project {
  return {
    id: crypto.randomUUID(),
    name: "新项目",
    description: "",
    templateId: (
      ws.templates.find((t) => t.profile === "pma8t-v08") ?? ws.templates[0]
    ).id,
    connectionIds: [ws.connections[0].id],
    cases: [],
  };
}
export function newCase(project: Project): SendCase {
  return {
    id: crypto.randomUUID(),
    name: `用例 ${project.cases.length + 1}`,
    connectionId: project.connectionIds[0] ?? "",
    connectionIds: project.connectionIds.slice(0, 1),
    intervalMs: 500,
    count: 10,
    signals: {},
  };
}

export function caseSignals(
  template: Template,
  metadata: Pma8tSignal[],
  table?: PointTable,
): CaseSignal[] {
  if (template.signalTable && !table) return [];
  if (template.signalTable || template.profile === "pma8t-v08")
    return metadata.map((pma) => ({
      key: template.signalTable ? `point:${pma.id}` : `pma:${pma.row}`,
      name: pma.name || pma.id,
      description: table?.source.fullTable
        ? `${pma.id}${pma.packageId ? ` · 包 ${pma.packageId}` : ""}${pma.description ? ` · ${pma.description}` : ""}`
        : `${pma.id} · ${pma.description} · 字节 ${pma.offset}${pma.kind === "BOOLEAN1" ? ` / bit ${pma.bit}` : ""}`,
      system: pma.system,
      kind: pma.kind,
      defaultValue: table?.source.fullTable
        ? (pma.defaultValue ?? "0")
        : String(defaultSignalValue(pma, table?.defaultPayloadHex)),
      table,
      pma,
    }));
  const result: CaseSignal[] = [];
  function walk(fields: Field[], path = "报文字段") {
    for (const field of fields) {
      if (!field.enabled) continue;
      if (field.kind === "group")
        walk(field.children, `${path} / ${field.name}`);
      else if (
        /^(?:u(?:8|16|32|64)|i(?:8|16|32|64)|f(?:32|64)|string|hex|file)$/.test(
          field.kind,
        )
      )
        result.push({
          key: `field:${field.id}`,
          name: field.name,
          description: `${path} · ${field.id}`,
          system: path,
          kind: field.kind,
          defaultValue: field.value,
          field,
        });
    }
  }
  walk(template.fields);
  return result;
}

export function validateCaseVariables(value: unknown) {
  if (value === undefined) return;
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).length > 1000 ||
    Object.entries(value).some(
      ([key, entry]) =>
        !key ||
        /[{}\r\n]/.test(key) ||
        ["seq", "timestamp", "random"].includes(key) ||
        typeof entry !== "string" ||
        entry.length > 1048576,
    )
  )
    throw new Error(
      "用例变量配置无效：值须为字符串，不能覆盖内置 seq、timestamp、random。",
    );
}

export function buildCasePayload(
  template: Template,
  item: SendCase,
  definitions: CaseSignal[],
): Payload {
  assertTemplateMode(template, true);
  if (!item.name.trim()) throw new Error("请填写用例名称。");
  if (
    !Number.isSafeInteger(item.intervalMs) ||
    item.intervalMs < 10 ||
    item.intervalMs > 86400000
  )
    throw new Error("发送间隔须为 10 至 86400000 毫秒。");
  if (!Number.isSafeInteger(item.count) || item.count < 0)
    throw new Error("发送次数须为非负整数，0 表示持续发送。");
  validateSimulation(item);
  const fleet = item.fleet;
  if (item.fleet) item = trainCase(item, trainList(item.fleet)[0]);
  if (item.jsonText !== undefined) {
    validateJsonMessage(item.jsonText);
    return {
      mode: "json",
      value: item.jsonText,
      encoding: "utf-8",
      escape: false,
      suffix: "",
      packet: { fields: [], variables: {}, sequence: 0 },
    };
  }
  const byKey = new Map(definitions.map((s) => [s.key, s]));
  for (const key of Object.keys(item.signals))
    if (!byKey.has(key))
      throw new Error(`信号 ${key} 已不存在，请重新选择报文或信号。`);
  const rules = {
    ...item.generators,
    ...(item.scenario && scenarioRules(item.scenario, byKey, item.intervalMs)),
  };
  for (const [key, value] of Object.entries(item.signals)) {
    const signal = byKey.get(key)!;
    if (
      !rules[key] &&
      isBooleanSignal(signal) &&
      value !== "0" &&
      value !== "1"
    )
      throw new Error(
        `信号「${signal.name}」为布尔类型，常量值只能为 0 或 1。`,
      );
  }
  if (Object.keys(rules).length > 128)
    throw new Error("每用例最多 128 个动态信号。");
  for (const [key, rule] of Object.entries(rules)) {
    if (!Object.hasOwn(item.signals, key) || !byKey.has(key))
      throw new Error("动态信号须先勾选且仍存在于点表中。");
    if (!item.scenario?.tracks[key]) validateGenerator(rule);
    if (!numericKind(byKey.get(key)!))
      throw new Error("动态生成仅支持数值或布尔信号。");
  }
  if (
    item.generatorOffsetMinutes !== undefined &&
    (!Number.isInteger(item.generatorOffsetMinutes) ||
      Math.abs(item.generatorOffsetMinutes) > 1439)
  )
    throw new Error("函数时区偏移须为 -1439 至 1439 分钟。");
  const generators: GeneratorTarget[] = [];
  const fields = structuredClone(template.fields);
  validateCaseVariables(item.variables);
  const variables = { ...template.variables, ...item.variables };
  if (
    !Object.hasOwn(item.variables ?? {}, "trainNumber") &&
    item.trainNumber !== undefined &&
    item.trainNumber !== ""
  ) {
    if (!/^\d{1,4}$/.test(item.trainNumber))
      throw new Error("列车编号须为 1–4 位数字。");
    if (fleet?.fieldId) {
      const train = trainFields(fields).find((f) => f.id === fleet.fieldId);
      if (!train)
        throw new Error(
          "指定的车号字段已失效，请重新选择可写入四位车号的文本字段。",
        );
      if (Object.hasOwn(item.signals, "field:" + train.id))
        throw new Error("车号字段已被用例信号覆盖，请先取消选择该信号。");
      train.value = "${trainNumber}";
    } else if (template.profile === "pma8t-v08") {
      const train = fields.find((f) => f.id === "train");
      if (train?.kind === "string") train.value = "${trainNumber}";
    }
    variables.trainNumber = item.trainNumber.padStart(4, "0");
    const usesTrain = (items: Field[]): boolean =>
      items.some((f) => {
        if (
          !f.enabled ||
          f.repeat === "0" ||
          (f.condition &&
            ((fleet && f.condition.variable === "trainNumber") ||
              variables[f.condition.variable] !== f.condition.equals))
        )
          return false;
        if (f.kind === "group") return usesTrain(f.children);
        const key = "field:" + f.id;
        const value = item.signals[key] ?? f.value;
        if (
          fleet &&
          f.truncate &&
          f.kind === "string" &&
          f.size !== null &&
          f.size < (f.encoding.startsWith("utf-16") ? 8 : 4)
        )
          return false;
        return !rules[key] && value.includes("${trainNumber}");
      });
    if (!usesTrain(fields))
      throw new Error(
        "当前报文未使用 ${trainNumber} 变量，请先在列车编号字段绑定该变量。",
      );
  }
  if (template.signalTable || template.profile === "pma8t-v08") {
    const table = definitions[0]?.table;
    if (template.signalTable && table?.source.id !== template.signalTable.id)
      throw new Error("项目点表尚未加载，请等待或重新导入Excel点表。");
    if (table?.source.fullTable)
      throw new Error(
        "当前点表按多包全量表（Kafka JSON）导入；若需发送到 TCP/UDP 二进制地址，请按单包导入点表或切换为 JSON 消息模式。",
      );
    const payloadId = template.signalTable?.fieldId ?? "payload";
    const payload = fields.find((f) => f.id === payloadId);
    if (
      !payload ||
      !payload.enabled ||
      payload.kind !== "hex" ||
      payload.repeat !== "1" ||
      payload.condition
    )
      throw new Error("点表载荷需要启用且只输出一次的 HEX 字段。");
    let bytes = payloadBytes(table?.defaultPayloadHex ?? defaultPayload());
    for (const [key, value] of Object.entries(item.signals)) {
      const signal = byKey.get(key)!;
      if (rules[key]) {
        if (rules[key].mode === "random") {
          const range = rules[key] as Extract<
            SignalGenerator,
            { mode: "random" }
          >;
          setSignalValue(bytes, signal.pma!, range.min);
          setSignalValue(bytes, signal.pma!, range.max);
        }
      } else bytes = setSignalValue(bytes, signal.pma!, value);
      if (Object.keys(rules).length)
        generators.push(
          generatorTarget(signal, rules[key] ?? { mode: "constant", value }),
        );
    }
    // Aliases can share bits. Reject contradictory overrides rather than silently choosing an order.
    for (const [key, value] of Object.entries(item.signals)) {
      const signal = byKey.get(key)!;
      const actual = signalValue(bytes, signal.pma!);
      const expected = rules[key]
        ? actual
        : typeof actual === "bigint"
          ? BigInt(value)
          : signal.kind === "REAL32"
            ? Math.fround(Number(value))
            : Number(value);
      if (!rules[key] && actual !== expected)
        throw new Error(
          `信号「${signal.name}」与其他选中信号的共享字节取值冲突。`,
        );
    }
    payload.value = Array.from(bytes, (b) =>
      b.toString(16).padStart(2, "0"),
    ).join(" ");
  } else {
    function apply(fields: Field[]) {
      for (const field of fields) {
        const key = `field:${field.id}`;
        if (Object.hasOwn(item.signals, key)) {
          if (rules[key])
            generators.push(generatorTarget(byKey.get(key)!, rules[key]));
          else field.value = item.signals[key];
        }
        apply(field.children);
      }
    }
    apply(fields);
  }
  return {
    mode: "builder",
    value: "",
    encoding: "utf-8",
    escape: false,
    suffix: "",
    packet: {
      fields,
      variables,
      sequence: 0,
      ...(generators.length
        ? {
            generators,
            generatorOffsetMinutes: item.generatorOffsetMinutes ?? 480,
          }
        : {}),
    },
  };
}

export function normalizeProtocolProjectId(raw?: string): string {
  if (!raw) return "";
  let s = raw.replace(/\0/g, "").trim().replace(/^0+/, "");
  if (/^pm[a-z0-9]/i.test(s)) s = s.slice(2).replace(/^0+/, "");
  return s.trim();
}

export function formatKafkaTrainId(raw?: string): string {
  const s = (raw ?? "").trim();
  if (!s) return "00001";
  return /^\d{1,5}$/.test(s) ? s.padStart(5, "0") : s;
}

export function detectTemplateProjectId(
  template: Template,
  definitions: CaseSignal[],
): string {
  const tableCode =
    definitions[0]?.table?.source.projectCode ||
    definitions.find((d) => d.pma?.projectCode?.trim())?.pma?.projectCode;
  if (tableCode) {
    const normalized = normalizeProtocolProjectId(tableCode);
    if (normalized) return normalized;
  }
  const projectField = template.fields.find(
    (f) => f.id === "project" && f.kind === "string" && f.value.trim(),
  );
  if (projectField && !projectField.value.includes("${")) {
    const normalized = normalizeProtocolProjectId(projectField.value);
    if (normalized) return normalized;
  }
  if (template.profile === "pma8t-v08") return "A8T";
  return "";
}

export function resolveKafkaProjectId(
  template: Template,
  item: SendCase,
  definitions: CaseSignal[],
  connection?: Pick<Connection, "kafkaProjectId">,
): string {
  const caseOverride = item.variables?.p_id?.trim();
  if (caseOverride) return caseOverride;
  const connOverride = connection?.kafkaProjectId?.trim();
  if (connOverride) return connOverride;
  return detectTemplateProjectId(template, definitions);
}

export function resolveKafkaTrainId(
  template: Template,
  item: SendCase,
): string {
  if (Object.hasOwn(item.variables ?? {}, "train_id")) {
    const explicit = item.variables!.train_id.trim();
    if (explicit)
      return /^\d{1,5}$/.test(explicit) ? explicit.padStart(5, "0") : explicit;
  }
  const raw =
    item.variables?.trainNumber?.trim() ||
    item.trainNumber?.trim() ||
    template.variables.trainNumber?.trim() ||
    "1";
  return formatKafkaTrainId(raw);
}

function validateKafkaPartition(partition: unknown) {
  if (
    partition !== undefined &&
    (typeof partition !== "number" ||
      !Number.isInteger(partition) ||
      partition < 0 ||
      partition > 2147483647)
  )
    throw new Error("Kafka 分区须为 0 至 2147483647 的整数。");
}

export function buildKafkaCasePayload(
  template: Template,
  item: SendCase,
  definitions: CaseSignal[],
  connection?: Pick<Connection, "kafkaProjectId">,
): Payload {
  validateKafkaPartition(item.kafkaPartition);
  assertTemplateMode(template, true);
  if (!item.name.trim()) throw new Error("请填写用例名称。");
  if (
    !Number.isSafeInteger(item.intervalMs) ||
    item.intervalMs < 10 ||
    item.intervalMs > 86400000
  )
    throw new Error("发送间隔须为 10 至 86400000 毫秒。");
  if (!Number.isSafeInteger(item.count) || item.count < 0)
    throw new Error("发送次数须为非负整数，0 表示持续发送。");
  validateSimulation(item);
  if (item.fleet) item = trainCase(item, trainList(item.fleet)[0]);
  if (item.jsonText !== undefined) {
    validateJsonMessage(item.jsonText);
    return {
      mode: "json",
      value: item.jsonText,
      encoding: "utf-8",
      escape: false,
      suffix: "",
      packet: { fields: [], variables: {}, sequence: 0 },
    };
  }
  if (template.signalTable) {
    const table = definitions[0]?.table;
    if (table?.source.id !== template.signalTable.id)
      throw new Error("项目点表尚未加载，请等待或重新导入Excel点表。");
  }
  if (!definitions.length)
    throw new Error(
      "当前项目没有可发送的全量表信号，请先导入 Excel 全量信号表。",
    );
  const byKey = new Map(definitions.map((s) => [s.key, s]));
  for (const key of Object.keys(item.signals))
    if (!byKey.has(key))
      throw new Error(`信号 ${key} 已不存在，请重新选择报文或信号。`);
  const rules = {
    ...item.generators,
    ...(item.scenario && scenarioRules(item.scenario, byKey, item.intervalMs)),
  };
  for (const [key, value] of Object.entries(item.signals)) {
    const signal = byKey.get(key)!;
    if (value.length > 1024)
      throw new Error(`信号「${signal.name}」的发送值不能超过 1024 个字符。`);
    if (
      !rules[key] &&
      isBooleanSignal(signal) &&
      value !== "0" &&
      value !== "1"
    )
      throw new Error(
        `信号「${signal.name}」为布尔类型，常量值只能为 0 或 1。`,
      );
  }
  if (Object.keys(rules).length > 128)
    throw new Error("每用例最多 128 个动态信号。");
  for (const [key, rule] of Object.entries(rules)) {
    if (!Object.hasOwn(item.signals, key) || !byKey.has(key))
      throw new Error("动态信号须先勾选且仍存在于点表中。");
    if (!item.scenario?.tracks[key]) validateGenerator(rule);
    if (!numericKind(byKey.get(key)!))
      throw new Error("动态生成仅支持数值或布尔信号。");
  }
  if (
    item.generatorOffsetMinutes !== undefined &&
    (!Number.isInteger(item.generatorOffsetMinutes) ||
      Math.abs(item.generatorOffsetMinutes) > 1439)
  )
    throw new Error("函数时区偏移须为 -1439 至 1439 分钟。");
  validateCaseVariables(item.variables);
  if (
    !Object.hasOwn(item.variables ?? {}, "trainNumber") &&
    item.trainNumber !== undefined &&
    item.trainNumber !== "" &&
    !/^\d{1,5}$/.test(item.trainNumber)
  )
    throw new Error("列车编号须为 1–5 位数字。");
  const signalsMap: Record<string, string> = {};
  for (const signal of definitions) {
    const vid = signal.pma?.id ?? signal.field?.id ?? signal.key;
    if (!Object.hasOwn(signalsMap, vid))
      signalsMap[vid] = signal.pma?.defaultValue ?? signal.defaultValue;
  }
  const generators: GeneratorTarget[] = [];
  for (const [key, value] of Object.entries(item.signals)) {
    const signal = byKey.get(key)!;
    const vid = signal.pma?.id ?? signal.field?.id ?? signal.key;
    if (rules[key]) {
      const target = generatorTarget(signal, rules[key]);
      target.id = vid;
      if (
        rules[key].mode === "random" &&
        signal.pma &&
        signal.kind !== "STRING"
      ) {
        const range = rules[key] as Extract<
          SignalGenerator,
          { mode: "random" }
        >;
        // Validate random bounds against signal numeric range using a scratch buffer.
        const scratch = new Uint8Array(8);
        const checkSignal = { ...signal.pma, offset: 0, baseOffset: 0 };
        setSignalValue(scratch, checkSignal, range.min);
        setSignalValue(scratch, checkSignal, range.max);
      }
      generators.push(target);
    } else {
      signalsMap[vid] = value;
    }
  }
  const now = Date.now();
  const trainId = resolveKafkaTrainId(template, item);
  const projectId = resolveKafkaProjectId(
    template,
    item,
    definitions,
    connection,
  );
  const variables: Record<string, string> = {
    ...template.variables,
    ...item.variables,
    trainNumber:
      item.variables?.trainNumber?.trim() ||
      item.trainNumber?.trim() ||
      template.variables.trainNumber ||
      trainId,
    ...(projectId ? { p_id: projectId } : {}),
  };
  return {
    mode: "kafka-signals",
    value: JSON.stringify({
      packKey: String(now),
      signals: signalsMap,
      time: now,
      train_id: trainId,
      p_id: projectId,
    }),
    encoding: "utf-8",
    escape: false,
    suffix: "",
    packet: {
      fields: [],
      variables,
      sequence: 0,
      ...(generators.length
        ? {
            generators,
            generatorOffsetMinutes: item.generatorOffsetMinutes ?? 480,
          }
        : {}),
    },
  };
}

const kafkaSignalsCache = new WeakMap<object, Record<string, unknown> | null>();
function parseKafkaSignalBytes(
  bytes: readonly number[] | Uint8Array,
): Record<string, unknown> | null {
  if (bytes.length < 2 || bytes[0] !== 0x7b) return null;
  const cached = kafkaSignalsCache.get(bytes);
  if (cached !== undefined) return cached;
  try {
    const raw = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes);
    const parsed: unknown = JSON.parse(new TextDecoder().decode(raw));
    const signals =
      parsed &&
      typeof parsed === "object" &&
      "signals" in parsed &&
      parsed.signals &&
      typeof parsed.signals === "object" &&
      !Array.isArray(parsed.signals)
        ? (parsed.signals as Record<string, unknown>)
        : null;
    kafkaSignalsCache.set(bytes, signals);
    return signals;
  } catch {
    kafkaSignalsCache.set(bytes, null);
    return null;
  }
}

export function actualSignalValue(
  bytes: readonly number[] | Uint8Array,
  packet: Pick<Packet, "spans">,
  signal: CaseSignal,
): string {
  if (!bytes.length) return "—";
  if (!packet.spans.length) {
    const kafkaSignals = parseKafkaSignalBytes(bytes);
    if (kafkaSignals) {
      const vid = signal.pma?.id ?? signal.field?.id ?? signal.key;
      const val = kafkaSignals[vid];
      return typeof val === "string"
        ? val
        : val !== undefined
          ? String(val)
          : "未输出";
    }
  }
  if (signal.pma) {
    const span = packet.spans.find(
      (s) => s.id === (signal.pma?.payloadFieldId ?? "payload"),
    );
    if (!span) return "无载荷定位";
    try {
      return String(
        signalValue(
          Uint8Array.from(bytes.slice(span.offset, span.offset + span.length)),
          signal.pma,
        ),
      );
    } catch {
      return "报文长度不足";
    }
  }
  function find(spans: Packet["spans"]): Packet["spans"][number] | undefined {
    for (const span of spans) {
      if (span.id === signal.field?.id) return span;
      const child = find(span.children ?? []);
      if (child) return child;
    }
  }
  const span = find(packet.spans);
  if (!span || span.offset + span.length > bytes.length) return "未输出";
  const data = Uint8Array.from(
    bytes.slice(span.offset, span.offset + span.length),
  );
  const view = new DataView(data.buffer);
  const le = signal.field?.endian === "le";
  const readers: Record<string, () => unknown> = {
    u8: () => view.getUint8(0),
    i8: () => view.getInt8(0),
    u16: () => view.getUint16(0, le),
    i16: () => view.getInt16(0, le),
    u32: () => view.getUint32(0, le),
    i32: () => view.getInt32(0, le),
    u64: () => view.getBigUint64(0, le),
    i64: () => view.getBigInt64(0, le),
    f32: () => view.getFloat32(0, le),
    f64: () => view.getFloat64(0, le),
    string: () =>
      new TextDecoder(
        signal.field?.encoding === "ascii" ? "utf-8" : signal.field?.encoding,
      )
        .decode(data)
        .replace(/\0/g, "␀"),
  };
  try {
    return readers[signal.kind]
      ? String(readers[signal.kind]())
      : Array.from(data, (b) => b.toString(16).padStart(2, "0")).join(" ");
  } catch {
    return "无法解码";
  }
}

export function validateProjects(value: unknown): asserts value is Project[] {
  if (!Array.isArray(value) || value.length > 100)
    throw new Error("项目列表格式无效（最多 100 个）。");
  const ids = new Set<string>();
  const object = (v: unknown): v is Record<string, unknown> =>
    typeof v === "object" && v !== null && !Array.isArray(v);
  for (const p of value) {
    if (
      !object(p) ||
      !["id", "name", "description", "templateId"].every(
        (k) => typeof p[k] === "string",
      ) ||
      ids.has(p.id as string) ||
      !Array.isArray(p.connectionIds) ||
      p.connectionIds.length > 100 ||
      !p.connectionIds.every((c) => typeof c === "string") ||
      new Set(p.connectionIds).size !== p.connectionIds.length ||
      !Array.isArray(p.cases) ||
      p.cases.length > 1000
    )
      throw new Error("项目配置无效或 ID 重复。");
    ids.add(p.id as string);
    if (p.configured !== undefined && typeof p.configured !== "boolean")
      throw new Error("项目配置完成标记无效。");
    if (
      p.trainNumbers !== undefined &&
      (!Array.isArray(p.trainNumbers) ||
        p.trainNumbers.length > 1000 ||
        !p.trainNumbers.every(
          (n) => typeof n === "string" && /^\d{1,4}$/.test(n),
        ))
    )
      throw new Error("项目列车清单无效。");
    const cases = new Set<string>();
    for (const c of p.cases) {
      if (
        c &&
        typeof c === "object" &&
        "jsonText" in c &&
        c.jsonText !== undefined
      ) {
        if (typeof c.jsonText !== "string")
          throw new Error("JSON 消息配置无效。");
        validateJsonMessage(c.jsonText);
      }
      if (
        !object(c) ||
        !["id", "name", "connectionId"].every(
          (k) => typeof c[k] === "string",
        ) ||
        cases.has(c.id as string) ||
        !Number.isSafeInteger(c.intervalMs) ||
        Number(c.intervalMs) < 10 ||
        Number(c.intervalMs) > 86400000 ||
        !Number.isSafeInteger(c.count) ||
        Number(c.count) < 0 ||
        !object(c.signals) ||
        Object.keys(c.signals).length > 30000 ||
        !Object.values(c.signals).every((v) => typeof v === "string")
      )
        throw new Error("用例配置无效。");
      if (
        c.trainNumber !== undefined &&
        (typeof c.trainNumber !== "string" ||
          (c.trainNumber !== "" && !/^\d{1,4}$/.test(c.trainNumber)))
      )
        throw new Error("用例列车编号无效。");
      validateKafkaPartition(c.kafkaPartition);
      validateCaseVariables(c.variables);
      if (c.generators !== undefined) {
        if (!object(c.generators) || Object.keys(c.generators).length > 128)
          throw new Error("用例动态信号配置无效。");
        for (const [key, rule] of Object.entries(c.generators)) {
          if (!Object.hasOwn(c.signals, key))
            throw new Error("动态信号不在已选信号中。");
          validateGenerator(rule);
        }
      }
      if (
        c.generatorOffsetMinutes !== undefined &&
        (!Number.isInteger(c.generatorOffsetMinutes) ||
          Math.abs(Number(c.generatorOffsetMinutes)) > 1439)
      )
        throw new Error("函数时区配置无效。");
      cases.add(c.id as string);
      if (
        c.connectionIds !== undefined &&
        (!Array.isArray(c.connectionIds) ||
          !c.connectionIds.length ||
          c.connectionIds.length > 100 ||
          !c.connectionIds.every((id) => typeof id === "string") ||
          new Set(c.connectionIds).size !== c.connectionIds.length ||
          c.connectionIds[0] !== c.connectionId)
      )
        throw new Error("用例发送地址列表无效。");
      validateSimulation(c as SendCase);
    }
    validateTestSuites(p.suites, cases);
  }
}
