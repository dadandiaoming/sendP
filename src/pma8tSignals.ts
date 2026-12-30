import source from "./pma8t/template.json";
export type Pma8tSignal = {
  id: string;
  packageId?: string;
  projectCode?: string;
  defaultValue?: string;
  row: number;
  system: string;
  car: string;
  port: string;
  name: string;
  description: string;
  note: string;
  kind: string;
  offset: number;
  bit: number;
  baseOffset?: number;
  payloadFieldId?: string;
  endian?: "le" | "be";
};

function width(signal: Pma8tSignal) {
  if (signal.kind === "BOOLEAN1") return 1;
  return Number(signal.kind.match(/\d+/)?.[0]) / 8;
}

export function payloadBytes(value: string): Uint8Array {
  const text = value.replace(/\s/g, "");
  if (text.length % 2 || !/^[0-9a-f]*$/i.test(text))
    throw new Error("载荷须为完整 HEX 字节。");
  return Uint8Array.from({ length: text.length / 2 }, (_, index) =>
    Number.parseInt(text.slice(index * 2, index * 2 + 2), 16),
  );
}

export function signalValue(bytes: Uint8Array, signal: Pma8tSignal) {
  const offset = signal.offset - (signal.baseOffset ?? 35);
  const length = width(signal);
  if (offset < 0 || offset + length > bytes.length)
    throw new Error("载荷长度不足，请检查全量载荷字段。");
  const view = new DataView(bytes.buffer, bytes.byteOffset + offset, length);
  const le = signal.endian === "le";
  switch (signal.kind) {
    case "BOOLEAN1":
      return (view.getUint8(0) >> signal.bit) & 1;
    case "UNSIGNED8":
      return view.getUint8(0);
    case "INTEGER8":
      return view.getInt8(0);
    case "UNSIGNED16":
      return view.getUint16(0, le);
    case "INTEGER16":
      return view.getInt16(0, le);
    case "UNSIGNED32":
      return view.getUint32(0, le);
    case "INTEGER32":
      return view.getInt32(0, le);
    case "UNSIGNED64":
      return view.getBigUint64(0, le);
    case "INTEGER64":
      return view.getBigInt64(0, le);
    case "REAL32":
      return view.getFloat32(0, le);
    case "REAL64":
      return view.getFloat64(0, le);
    default:
      throw new Error("不支持的信号类型");
  }
}

export function setSignalValue(
  bytes: Uint8Array,
  signal: Pma8tSignal,
  input: string,
) {
  const length = width(signal);
  const signed = signal.kind.startsWith("INTEGER");
  const bits = signal.kind === "BOOLEAN1" ? 1 : length * 8;
  if (signal.kind.startsWith("REAL") || bits === 64) {
    signalValue(bytes, signal);
    const output = bytes.slice();
    const view = new DataView(
      output.buffer,
      signal.offset - (signal.baseOffset ?? 35),
      length,
    );
    const le = signal.endian === "le";
    if (signal.kind.startsWith("REAL")) {
      const n = Number(input);
      if (
        !input.trim() ||
        !Number.isFinite(n) ||
        (signal.kind === "REAL32" && !Number.isFinite(Math.fround(n)))
      )
        throw new Error("浮点值无效或超出范围。");
      if (signal.kind === "REAL32") view.setFloat32(0, n, le);
      else view.setFloat64(0, n, le);
    } else {
      let n: bigint;
      try {
        n = BigInt(input);
      } catch {
        throw new Error("请输入有效64位整数。");
      }
      const min = signed ? -(1n << 63n) : 0n,
        max = signed ? (1n << 63n) - 1n : (1n << 64n) - 1n;
      if (n < min || n > max) throw new Error("64位整数超出范围。");
      if (signed) view.setBigInt64(0, n, le);
      else view.setBigUint64(0, n, le);
    }
    return output;
  }
  if (!/^(?:-?\d+|0x[\da-f]+)$/i.test(input.trim()))
    throw new Error("请输入十进制整数或 0x 十六进制整数。");
  const value = Number(input);
  const minimum = signed ? -(2 ** (bits - 1)) : 0;
  const maximum = signed ? 2 ** (bits - 1) - 1 : 2 ** bits - 1;
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum)
    throw new Error(`取值范围为 ${minimum} 至 ${maximum}。`);
  signalValue(bytes, signal);
  const output = bytes.slice();
  const offset = signal.offset - (signal.baseOffset ?? 35);
  const view = new DataView(output.buffer, offset, length);
  const le = signal.endian === "le";
  switch (signal.kind) {
    case "BOOLEAN1":
      output[offset] =
        (output[offset] & ~(1 << signal.bit)) | (value << signal.bit);
      break;
    case "UNSIGNED8":
      view.setUint8(0, value);
      break;
    case "INTEGER8":
      view.setInt8(0, value);
      break;
    case "UNSIGNED16":
      view.setUint16(0, value, le);
      break;
    case "INTEGER16":
      view.setInt16(0, value, le);
      break;
    case "UNSIGNED32":
      view.setUint32(0, value, le);
      break;
    case "INTEGER32":
      view.setInt32(0, value, le);
      break;
  }
  return output;
}

// The template payload already includes valid workbook defaults and zero fallbacks.
const defaultPayloadHex = source.fields.find(
  (field) => field.id === "payload",
)!.value;
const defaultPayloadBytes = payloadBytes(defaultPayloadHex);

const defaultCache = new Map<string, Uint8Array>();
export function defaultSignalValue(signal: Pma8tSignal, sourceHex?: string) {
  if (sourceHex === undefined) return signalValue(defaultPayloadBytes, signal);
  let bytes = defaultCache.get(sourceHex);
  if (!bytes) {
    bytes = payloadBytes(sourceHex);
    if (defaultCache.size >= 4) defaultCache.clear();
    defaultCache.set(sourceHex, bytes);
  }
  return signalValue(bytes, signal);
}

export function resetSignalValue(
  bytes: Uint8Array,
  signal: Pma8tSignal,
  sourceHex?: string,
) {
  return setSignalValue(
    bytes,
    signal,
    String(defaultSignalValue(signal, sourceHex)),
  );
}

export function defaultPayload() {
  return defaultPayloadHex;
}
