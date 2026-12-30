import { validatePointSource } from "./pointTables";
import type { PointTableSource } from "./pointTables";
import type { GeneratorTarget } from "./signalGenerators";
import pma8tTemplate from "./pma8t/template.json";
import { caseConnectionIds, validateProjects } from "./projectModel";
import type { Project } from "./projectModel";
export const millisEncodings = {
  split100: "按百位拆分（633 → 06 21）",
  u16be: "16 位大端（633 → 02 79）",
  u16le: "16 位小端（633 → 79 02）",
} as const;
export type DateTimeConfig = {
  offsetMinutes: number;
  millisEncoding: keyof typeof millisEncodings;
};
export const defaultDateTime: DateTimeConfig = {
  offsetMinutes: 480,
  millisEncoding: "split100",
};

export type Field = {
  id: string;
  name: string;
  kind: string;
  value: string;
  enabled: boolean;
  endian: string;
  encoding: string;
  size: number | null;
  pad: number;
  padSide?: "start" | "end";
  truncate: boolean;
  repeat: string;
  condition: { variable: string; equals: string } | null;
  children: Field[];
  range: string[];
  offset: number;
  crc: {
    polynomial: number;
    initial: number;
    xorOut: number;
    reflected: boolean;
  } | null;
  datetime?: DateTimeConfig | null;
};
export type Framing = {
  mode: string;
  delimiter: string;
  fixed: number;
  offset: number;
  width: number;
  endian: string;
  adjustment: number;
};
export type Connection = {
  id: string;
  name: string;
  protocol: string;
  websocketUrl?: string;
  kafkaBrokers?: string;
  kafkaTopic?: string;
  kafkaSecurityProtocol?: "PLAINTEXT" | "SASL_PLAINTEXT";
  kafkaUsername?: string;
  kafkaProjectId?: string;
  host: string;
  port: number;
  localHost: string;
  localPort: number;
  timeoutMs: number;
  reconnect: boolean;
  keepAlive: boolean;
  transmitFormat?: "raw" | "base64-line";
  framing: Framing;
  replies: { contains: string; reply: string }[];
};
export type Template = {
  mode?: "manual" | "excel";
  profile?: string;
  signalTable?: PointTableSource;
  pmaHeaderRevision?: 1;
  id: string;
  name: string;
  description: string;
  fields: Field[];
  variables: Record<string, string>;
};
export function templateMode(template: Template): "manual" | "excel" {
  return (
    template.mode ??
    (template.signalTable || template.profile === "pma8t-v08"
      ? "excel"
      : "manual")
  );
}
export function assertTemplateMode(template: Template, ready = false) {
  if (
    template.mode !== undefined &&
    !["manual", "excel"].includes(template.mode)
  )
    throw new Error("模板模式只能为空模板或Excel信号表模板。");
  if (
    templateMode(template) === "manual" &&
    (template.signalTable || template.profile === "pma8t-v08")
  )
    throw new Error("空模板不支持Excel信号表。");
  if (ready && template.mode === "excel" && !template.signalTable)
    throw new Error("请先上传Excel信号表，再配置发送用例。");
}
export type Workspace = {
  version: 1;
  projects?: Project[];
  connections: Connection[];
  templates: Template[];
  activeConnection: string;
  activeTemplate: string;
};
export type NetworkEvent = {
  elapsedMs?: number;
  connectionId: string;
  kind: string;
  peer: string;
  message: string;
  bytes: number[];
  timestamp: number;
  tx: number;
  rx: number;
  txBytes: number;
  rxBytes: number;
  spans?: Span[];
  packetBytes?: number[];
};
export type Span = {
  id: string;
  name: string;
  offset: number;
  length: number;
  children?: Span[];
  unitLength?: number;
};
export type Packet = {
  bytes: number[];
  hex: string;
  spans: Span[];
};
export type Payload = {
  mode: string;
  value: string;
  encoding: string;
  escape: boolean;
  suffix: string;
  packet: {
    fields: Field[];
    variables: Record<string, string>;
    sequence: number;
    iteration?: number;
    elapsedMs?: number;
    generatorOffsetMinutes?: number;
    generators?: GeneratorTarget[];
  };
};
export const uid = () => crypto.randomUUID();
export const hex = (b: number[]) =>
  b.map((n) => n.toString(16).padStart(2, "0").toUpperCase()).join(" ");
export const field = (name = "新字段", kind = "hex", value = ""): Field => ({
  id: uid(),
  name,
  kind,
  value,
  enabled: true,
  endian: "le",
  encoding: "utf-8",
  size: null,
  pad: 0,
  padSide: "end",
  truncate: false,
  repeat: "1",
  condition: null,
  children: [],
  range: [],
  offset: 0,
  crc: null,
});
export const newConnection = (): Connection => ({
  id: uid(),
  name: "本地连接",
  protocol: "tcp-client",
  host: "127.0.0.1",
  port: 9000,
  localHost: "0.0.0.0",
  localPort: 0,
  timeoutMs: 5000,
  reconnect: false,
  keepAlive: true,
  framing: {
    mode: "raw",
    delimiter: "0D 0A",
    fixed: 16,
    offset: 0,
    width: 2,
    endian: "le",
    adjustment: 2,
  },
  replies: [],
});
export function createPma8tTemplate(): Template {
  const template: unknown = structuredClone(pma8tTemplate);
  validateTemplate(template);
  return template;
}
export function migratePma8tTemplate(template: Template): Template {
  if (template.profile !== "pma8t-v08") return template;
  const revisedFields: Record<string, Partial<Field>> = {
    "message-id": {
      name: "预留19–22（messageId）",
      kind: "u32",
      value: "11",
      endian: "be",
    },
    "frame-index": {
      name: "预留23（分包序号）",
      kind: "u8",
      value: "10",
      endian: "be",
    },
    "frame-count": {
      name: "预留24（totalFrames）",
      kind: "u8",
      value: "0",
      endian: "be",
    },
  };
  return {
    ...template,
    pmaHeaderRevision: 1,
    fields: template.fields.map((field) => {
      if (template.pmaHeaderRevision !== 1 && revisedFields[field.id]) {
        return {
          ...field,
          ...revisedFields[field.id],
          enabled: true,
          condition: null,
          repeat: "1",
        };
      }
      return field.id === "project" &&
        field.kind === "string" &&
        field.size === 6 &&
        field.pad === 0 &&
        field.padSide === undefined
        ? { ...field, padSide: "start" }
        : field.id === "train" &&
            field.kind === "string" &&
            field.size === 4 &&
            field.pad === 0 &&
            field.padSide === undefined &&
            template.fields.some(
              (prefix) =>
                prefix.id === "train-prefix" &&
                prefix.kind === "hex" &&
                prefix.value.replace(/\s/g, "") === "0000",
            )
          ? { ...field, pad: 48, padSide: "start" }
          : field;
    }),
  };
}
export function initialWorkspace(): Workspace {
  const c = newConnection();
  const header = field("包头", "hex", "AA 55");
  const type = field("消息类型", "u8", "1");
  const seq = field("序号", "u16", "${seq}");
  const data = field("数据", "string", "${message}");
  const length = { ...field("数据长度", "length"), range: [data.id] };
  const crc = {
    ...field("CRC16 / MODBUS", "crc16"),
    range: [type.id, seq.id, length.id, data.id],
  };
  const t: Template = {
    id: uid(),
    name: "设备通信报文",
    description: "AA55 包头 · 小端序 · CRC16/MODBUS",
    fields: [
      header,
      type,
      seq,
      length,
      data,
      crc,
      field("包尾", "hex", "0D 0A"),
    ],
    variables: { message: "Hello, SendP" },
  };
  return {
    version: 1,
    connections: [c],
    templates: [t, createPma8tTemplate()],
    activeConnection: c.id,
    activeTemplate: t.id,
  };
}
export const kinds: Record<string, string> = {
  hex: "HEX 字节",
  string: "字符串",
  u8: "uint8",
  u16: "uint16",
  u32: "uint32",
  u64: "uint64",
  i8: "int8",
  i16: "int16",
  i32: "int32",
  i64: "int64",
  f32: "float32",
  f64: "float64",
  datetime8: "日期时间（8 字节）",
  length: "自动长度",
  sum8: "SUM8",
  xor8: "XOR8",
  crc16: "CRC16",
  crc32: "CRC32",
  group: "嵌套结构",
  file: "文件字节",
};
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
function validateFields(v: unknown, depth = 0): asserts v is Field[] {
  if (!Array.isArray(v) || v.length > 512 || (v.length > 0 && depth > 16))
    throw new Error("字段结构无效或超过限制");
  const ids = new Set();
  for (const f of v) {
    if (
      !object(f) ||
      typeof f.id !== "string" ||
      !f.id ||
      ids.has(f.id) ||
      typeof f.name !== "string" ||
      typeof f.kind !== "string" ||
      !Object.hasOwn(kinds, f.kind)
    )
      throw new Error("字段 ID、名称或类型无效");
    ids.add(f.id);
    for (const k of ["value", "endian", "encoding", "repeat"])
      if (typeof f[k] !== "string") throw new Error(`字段 ${k} 无效`);
    if (
      typeof f.enabled !== "boolean" ||
      typeof f.truncate !== "boolean" ||
      !Array.isArray(f.range) ||
      !f.range.every((x) => typeof x === "string") ||
      typeof f.offset !== "number" ||
      typeof f.pad !== "number" ||
      (f.size !== null && (!Number.isInteger(f.size) || Number(f.size) < 0))
    )
      throw new Error("字段属性无效");
    if (f.padSide !== undefined && f.padSide !== "start" && f.padSide !== "end")
      throw new Error("补齐方向必须为 start 或 end");
    if (
      f.condition !== null &&
      (!object(f.condition) ||
        typeof f.condition.variable !== "string" ||
        typeof f.condition.equals !== "string")
    )
      throw new Error("条件无效");
    if (
      f.crc !== null &&
      (!object(f.crc) ||
        !["polynomial", "initial", "xorOut"].every(
          (k) => typeof (f.crc as Record<string, unknown>)[k] === "number",
        ) ||
        typeof f.crc.reflected !== "boolean")
    )
      throw new Error("CRC 参数无效");
    if (
      f.datetime != null &&
      (!object(f.datetime) ||
        typeof f.datetime.offsetMinutes !== "number" ||
        !Number.isInteger(f.datetime.offsetMinutes) ||
        Math.abs(f.datetime.offsetMinutes) > 1439 ||
        typeof f.datetime.millisEncoding !== "string" ||
        !Object.hasOwn(millisEncodings, f.datetime.millisEncoding))
    )
      throw new Error("日期时间字段的时区偏移或毫秒编码无效");
    validateFields(f.children, depth + 1);
  }
}
export function validateTemplate(
  v: unknown,
  options: { allowMissingPayload?: boolean } = {},
): asserts v is Template {
  if (
    !object(v) ||
    typeof v.id !== "string" ||
    typeof v.name !== "string" ||
    typeof v.description !== "string" ||
    !object(v.variables) ||
    !Object.values(v.variables).every((x) => typeof x === "string")
  )
    throw new Error("模板格式无效");
  if (v.profile !== undefined && typeof v.profile !== "string")
    throw new Error("模板标识无效");
  if (v.pmaHeaderRevision !== undefined && v.pmaHeaderRevision !== 1)
    throw new Error("PMA8T 包头修订号无效");
  if (v.signalTable !== undefined) {
    validatePointSource(v.signalTable);
    if (
      !options.allowMissingPayload &&
      !(v.signalTable as PointTableSource).fullTable &&
      (!Array.isArray(v.fields) ||
        !v.fields.some(
          (f: unknown) =>
            typeof f === "object" &&
            f !== null &&
            "id" in f &&
            f.id === (v.signalTable as PointTableSource).fieldId,
        ))
    )
      throw new Error("点表载荷字段不存在。");
  }
  assertTemplateMode(v as Template);
  validateFields(v.fields);
}
export function validateWorkspace(
  v: unknown,
  options: { allowDraftTemplates?: boolean } = {},
): asserts v is Workspace {
  if (
    !object(v) ||
    v.version !== 1 ||
    !Array.isArray(v.connections) ||
    !v.connections.length ||
    !Array.isArray(v.templates) ||
    !v.templates.length ||
    v.templates.length > 100 ||
    v.connections.length > 100
  )
    throw new Error("工作区格式无效");
  for (const t of v.templates)
    validateTemplate(t, { allowMissingPayload: options.allowDraftTemplates });
  if (v.projects !== undefined) validateProjects(v.projects);
  for (const c of v.connections) {
    if (
      !object(c) ||
      !["id", "name", "protocol", "host", "localHost"].every(
        (k) => typeof c[k] === "string",
      ) ||
      !["tcp-client", "tcp-server", "udp", "websocket", "kafka"].includes(
        String(c.protocol),
      ) ||
      (c.websocketUrl !== undefined && typeof c.websocketUrl !== "string") ||
      (c.kafkaBrokers !== undefined && typeof c.kafkaBrokers !== "string") ||
      (c.kafkaUsername !== undefined && typeof c.kafkaUsername !== "string") ||
      (c.kafkaSecurityProtocol !== undefined && !["PLAINTEXT","SASL_PLAINTEXT"].includes(String(c.kafkaSecurityProtocol))) ||
      (c.kafkaTopic !== undefined && typeof c.kafkaTopic !== "string") ||
      (c.kafkaProjectId !== undefined &&
        typeof c.kafkaProjectId !== "string") ||
      !["port", "localPort", "timeoutMs"].every((k) =>
        Number.isInteger(c[k]),
      ) ||
      typeof c.reconnect !== "boolean" ||
      typeof c.keepAlive !== "boolean" ||
      (c.transmitFormat !== undefined &&
        !["raw", "base64-line"].includes(String(c.transmitFormat))) ||
      !object(c.framing) ||
      !Array.isArray(c.replies)
    )
      throw new Error("连接配置无效");
    const f = c.framing;
    if (
      !["raw", "delimiter", "fixed", "length"].includes(String(f.mode)) ||
      typeof f.delimiter !== "string" ||
      typeof f.endian !== "string" ||
      !["fixed", "offset", "width", "adjustment"].every((k) =>
        Number.isInteger(f[k]),
      )
    )
      throw new Error("分帧配置无效");
    for (const r of c.replies)
      if (
        !object(r) ||
        typeof r.contains !== "string" ||
        typeof r.reply !== "string"
      )
        throw new Error("自动回复规则无效");
  }
  if (
    new Set(v.templates.map((t) => t.id)).size !== v.templates.length ||
    new Set(v.connections.map((c) => c.id)).size !== v.connections.length
  )
    throw new Error("配置 ID 重复");
  if (
    !v.connections.some((c) => c.id === v.activeConnection) ||
    !v.templates.some((t) => t.id === v.activeTemplate)
  )
    throw new Error("选中的配置不存在");
  const templateIds = new Set(v.templates.map((t) => t.id));
  const connectionIds = new Set(v.connections.map((c) => c.id));
  for (const project of v.projects ?? []) {
    if (
      !templateIds.has(project.templateId) ||
      project.connectionIds.some((id) => !connectionIds.has(id)) ||
      project.cases.some((item) =>
        caseConnectionIds(item).some(
          (id) => !project.connectionIds.includes(id),
        ),
      )
    )
      throw new Error("项目关联的报文、连接或用例连接不存在");
  }
}
export function loadWorkspace(): { workspace: Workspace; warning: string } {
  try {
    const raw = localStorage.getItem("sendp.workspace.v1");
    if (!raw) return { workspace: initialWorkspace(), warning: "" };
    const v: unknown = JSON.parse(raw);
    validateWorkspace(v, { allowDraftTemplates: true });
    try {
      localStorage.setItem("sendp.workspace.v1.backup-before-load", raw);
    } catch {
      return {
        workspace: v,
        warning:
          "原有项目已加载，但配置备份失败，已暂停自动保存以保护原始数据，请先导出工作区。",
      };
    }
    v.templates = v.templates.map(migratePma8tTemplate);
    if (
      !v.templates.some((template) => template.id === pma8tTemplate.id) &&
      v.templates.length < 100
    )
      v.templates.push(createPma8tTemplate());
    return { workspace: v, warning: "" };
  } catch (error) {
    return {
      workspace: initialWorkspace(),
      warning: `本地配置暂时无法加载：${String(error)}。原始数据保留在 sendp.workspace.v1，已暂停自动保存，未删除任何项目。`,
    };
  }
}
