import { payloadBytes, signalValue } from "./pma8tSignals";
import type { CaptureInfo } from "./pcapDecoder";
import type { Pma8tSignal } from "./pma8tSignals";

export type NifiFrame = {
  bytes: Uint8Array;
  fileOffset: number;
  projectCode: string;
  train: string;
  frameSerialId: number;
  packageId: number;
  totalPackages: number;
  payloadLength: number;
  timestamp: string;
  timeError?: string;
  capture?: CaptureInfo;
};
export type NifiResult = {
  vid: string;
  status: "ok" | "absent" | "unknown" | "ambiguous" | "invalid";
  message: string;
  timestamp: string;
  signal?: Pma8tSignal;
  value?: string;
  offset?: number;
  width?: number;
  hex?: string;
};
export const NIFI_FILE_LIMIT = 16 * 1024 * 1024;
export const byteHex = (n: number) =>
  n.toString(16).padStart(2, "0").toUpperCase();
const ascii = (bytes: Uint8Array) =>
  String.fromCharCode(...bytes)
    .replace(/\0/g, "")
    .trim();

function packetTime(bytes: Uint8Array): string {
  const [yy, month, day, hour, minute, second, hi, lo] = bytes.subarray(25, 33);
  const year = 2000 + yy;
  const millis = hi * 100 + lo;
  const date = new Date(
    Date.UTC(year, month - 1, day, hour, minute, second, millis),
  );
  if (
    yy > 99 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day ||
    hour > 23 ||
    minute > 59 ||
    second > 59 ||
    hi > 9 ||
    lo > 99
  )
    throw new Error("报文时间字段无效");
  const pad = (n: number, width = 2) => String(n).padStart(width, "0");
  // Calendar bytes contain no timezone. Never substitute the import/computer time.
  return `${year}-${pad(month)}-${pad(day)} ${pad(hour)}:${pad(minute)}:${pad(second)}.${pad(millis, 3)}`;
}

export function decodeNifiInput(
  input: Uint8Array,
  format: "auto" | "binary" | "hex" | "base64" = "auto",
): Uint8Array {
  if (!input.length || input.length > NIFI_FILE_LIMIT)
    throw new Error("NiFi 文件须为 1 字节至 16 MiB。");
  if (
    format === "binary" ||
    (format === "auto" &&
      input[0] === 0xaa &&
      input[1] === 0xab &&
      input[2] === 0xac)
  )
    return input;
  const text = new TextDecoder("utf-8", { fatal: true }).decode(input).trim();
  if (
    format === "hex" ||
    (format === "auto" &&
      /^[\da-f\s]+$/i.test(text) &&
      text.replace(/\s/g, "").length % 2 === 0)
  )
    return payloadBytes(text);
  // Decode each NiFi line separately: each can have its own '=' padding.
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const chunks = lines.map((line) => {
    if (
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(
        line,
      )
    )
      throw new Error("Base64 行格式无效。");
    const binary = atob(line);
    if (btoa(binary) !== line) throw new Error("Base64 补位无效。");
    return Uint8Array.from(binary, (c) => c.charCodeAt(0));
  });
  const bytes = new Uint8Array(
    chunks.reduce((n, chunk) => n + chunk.length, 0),
  );
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

export function parseNifiFrames(bytes: Uint8Array): NifiFrame[] {
  if (!bytes.length || bytes.length > NIFI_FILE_LIMIT)
    throw new Error("报文大小无效。");
  const frames: NifiFrame[] = [];
  let offset = 0;
  while (offset < bytes.length) {
    if (frames.length >= 10000) throw new Error("单次最多导入 10000 包。");
    const rest = bytes.subarray(offset);
    if (rest.length < 40)
      throw new Error(`文件偏移 ${offset}：报文不完整，至少需要 40 字节。`);
    if (rest[0] !== 0xaa || rest[1] !== 0xab || rest[2] !== 0xac)
      throw new Error(`文件偏移 ${offset}：未找到 AA AB AC 包头。`);
    const payloadLength = rest[33] * 256 + rest[34];
    const length = payloadLength + 40;
    if (rest.length < length)
      throw new Error(
        `文件偏移 ${offset}：报文截断，声明 ${length} 字节，实际剩余 ${rest.length} 字节。`,
      );
    if (
      rest[length - 3] !== 0xba ||
      rest[length - 2] !== 0xbb ||
      rest[length - 1] !== 0xbc
    )
      throw new Error(
        `文件偏移 ${offset}：长度字段指定位置的 BA BB BC 包尾无效。`,
      );
    if (rest[24] > 0 && rest[23] > rest[24])
      throw new Error(
        `文件偏移 ${offset}：帧序列号 / 总包数无效（帧序列号 ${rest[23]}，总包数 ${rest[24]}）。`,
      );
    let timestamp = "—",
      timeError: string | undefined;
    try {
      timestamp = packetTime(rest);
    } catch (e) {
      timeError = (e as Error).message;
    }
    const frameSerialId = rest[23];
    frames.push({
      bytes: rest.slice(0, length),
      fileOffset: offset,
      projectCode: ascii(rest.subarray(6, 12)),
      train: ascii(rest.subarray(12, 18)),
      frameSerialId,
      packageId: frameSerialId + 1,
      totalPackages: rest[24],
      payloadLength,
      timestamp,
      timeError,
    });
    offset += length;
  }
  return frames;
}

export function parseVids(text: string): string[] {
  const vids = [
    ...new Set(
      text
        .split(/[\s,，;；、]+/)
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
  if (vids.length > 1000) throw new Error("每次最多查询 1000 个 VID。");
  if (vids.some((vid) => vid.length > 128))
    throw new Error("单个 VID 最多 128 个字符。");
  return vids;
}
const projectKey = (code: string) => code.trim().replace(/^0+(?=.)/, "");
const packageMatches = (id: string | undefined, n: number) =>
  id !== undefined && /^\d+$/.test(id.trim()) && Number(id) === n;
export function signalIndex(signals: Pma8tSignal[]) {
  const index = new Map<string, Pma8tSignal[]>();
  for (const signal of signals) {
    const entries = index.get(signal.id);
    if (entries) entries.push(signal);
    else index.set(signal.id, [signal]);
  }
  return index;
}
export function queryNifiSignals(
  frame: NifiFrame,
  signals: Pma8tSignal[] | Map<string, Pma8tSignal[]>,
  vids: string[],
): NifiResult[] {
  const index = Array.isArray(signals) ? signalIndex(signals) : signals;
  return vids.map((vid) => {
    const base = { vid, timestamp: frame.timestamp };
    const definitions = index.get(vid);
    if (!definitions?.length)
      return { ...base, status: "unknown", message: "全量表中未找到这个 VID" };
    const project = definitions.filter(
      (s) =>
        !s.projectCode ||
        projectKey(s.projectCode) === projectKey(frame.projectCode),
    );
    if (!project.length)
      return {
        ...base,
        status: "absent",
        message: "这个信号不在这个包里面（项目编号不匹配）",
      };
    if (project.some((s) => !s.packageId))
      return {
        ...base,
        status: "invalid",
        message: "信号缺少包 ID，请重新导入解析全量表",
      };
    const framePackageId = frame.packageId ?? frame.frameSerialId + 1;
    const matched = project.filter((s) =>
      packageMatches(s.packageId, framePackageId),
    );
    if (!matched.length)
      return {
        ...base,
        status: "absent",
        message: `这个信号不在这个包里面（所属包 ID ${[...new Set(project.map((s) => s.packageId))].join("、")}，当前帧序列号 ${frame.frameSerialId} / 包 ID ${framePackageId}）`,
      };
    if (matched.length > 1)
      return {
        ...base,
        status: "ambiguous",
        message: "当前项目和分包中存在重复 VID，无法唯一解析，请核对全量表",
      };
    const signal = matched[0];
    const width =
      signal.kind === "BOOLEAN1"
        ? 1
        : Number(signal.kind.match(/\d+/)?.[0]) / 8;
    const offset = signal.offset;
    if (
      !Number.isSafeInteger(offset) ||
      offset < 35 ||
      ![1, 2, 4, 8].includes(width) ||
      offset + width > 35 + frame.payloadLength
    )
      return {
        ...base,
        signal,
        status: "invalid",
        message: "信号位置超出本包载荷范围，无法解析",
      };
    try {
      const value = String(
        signalValue(frame.bytes, { ...signal, baseOffset: 0 }),
      );
      return {
        ...base,
        signal,
        status: "ok",
        value,
        offset,
        width,
        hex: Array.from(
          frame.bytes.subarray(offset, offset + width),
          byteHex,
        ).join(" "),
        message: frame.timeError ?? "解析成功",
      };
    } catch (e) {
      return {
        ...base,
        signal,
        status: "invalid",
        message: (e as Error).message,
      };
    }
  });
}

export type NifiSource = {
  name: string;
  frames: NifiFrame[];
  error?: string;
  warnings?: string[];
};
export type NifiBatchResult = NifiResult & {
  sourceIndex: number;
  fileName: string;
  frameIndex: number;
  frameSerialId: number;
  packageId: number;
  train: string;
};
export function parseNifiSources(
  entries: { name: string; bytes: Uint8Array; error?: string | null }[],
  format: Parameters<typeof decodeNifiInput>[1] = "auto",
): NifiSource[] {
  return entries.map((entry) => {
    try {
      if (entry.error) throw new Error(entry.error);
      return {
        name: entry.name,
        frames: parseNifiFrames(decodeNifiInput(entry.bytes, format)),
      };
    } catch (error) {
      return { name: entry.name, frames: [], error: (error as Error).message };
    }
  });
}
export function queryNifiBatch(
  sources: NifiSource[],
  signals: Pma8tSignal[],
  vids: string[],
): NifiBatchResult[] {
  const count = sources.reduce((n, s) => n + s.frames.length, 0) * vids.length;
  if (count > 250000)
    throw new Error("查询结果超过 250000 行，请减少 VID 或分批导入文件。");
  const index = signalIndex(signals);
  return sources.flatMap((source, sourceIndex) =>
    source.frames.flatMap((frame, frameIndex) =>
      queryNifiSignals(frame, index, vids).map((result) => ({
        ...result,
        sourceIndex,
        fileName: source.name,
        frameIndex,
        frameSerialId: frame.frameSerialId,
        packageId: frame.packageId,
        train: frame.train,
      })),
    ),
  );
}

export function normalizeTrain(input: string): string {
  const train = input.trim();
  if (!/^\d{1,4}$/.test(train))
    throw new Error("请输入 1–4 位数字车号，例如 15 或 0015。");
  return train.padStart(4, "0");
}

export function parseFrameSerialIds(input: string): number[] | undefined {
  const trimmed = input.trim();
  if (!trimmed) return undefined;
  const tokens = trimmed
    .split(/[\s,，;；、]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const ids: number[] = [];
  for (const token of tokens) {
    const value = Number(token);
    if (
      !/^\d+$/.test(token) ||
      !Number.isInteger(value) ||
      value < 0 ||
      value > 255
    )
      throw new Error(
        "帧序列号须为 0–255 的整数（多个可用逗号或空格分隔），留空查询全部帧。",
      );
    if (!ids.includes(value)) ids.push(value);
  }
  return ids.length ? ids : undefined;
}
