import type { CaseSignal, SendCase } from "./projectModel";
export type SignalGenerator =
  | { mode: "random"; min: string; max: string }
  | { mode: "function"; code: string };
export type TimelineRule = {
  mode: "timeline";
  repeat: boolean;
  intervalMs: number;
  stages: { durationMs: number; value: string; linear: boolean }[];
};
export type GeneratorRule =
  SignalGenerator | TimelineRule | { mode: "constant"; value: string };
export type GeneratorTarget = {
  id: string;
  name: string;
  fieldId: string;
  kind: string;
  byteOffset: number;
  bit: number;
  endian: string;
  defaultValue: string;
  rule: GeneratorRule;
};
export const timeFunctions = [
  "Year",
  "Shortyear",
  "Month",
  "Day",
  "Hour",
  "Minute",
  "Second",
  "Millisecond",
];
export const functionExamples = [
  { name: "帧序号递增", code: "return index % 100;" },
  { name: "开关交替", code: "return index % 2;" },
  {
    name: "自定义函数",
    code: "fn generate(n) {\n  if n % 10 < 5 { return 1; }\n  return 0;\n}\nreturn generate(index);",
  },
  {
    name: "正弦波（整数）",
    code: "return (50.0 + 20.0 * sin(index.to_float() / 10.0)).round().to_int();",
  },
];
export function isBooleanSignal(signal: Pick<CaseSignal, "kind">): boolean {
  return /^(BOOLEAN1?|BOOL|BIT|布尔)$/.test(signal.kind.trim().toUpperCase());
}
export function numericKind(signal: CaseSignal): string | undefined {
  if (isBooleanSignal(signal)) return "bool";
  if (signal.pma)
    return signal.kind === "BOOLEAN1"
      ? "bool"
      : signal.kind === "STRING"
        ? undefined
        : signal.kind
            .replace("UNSIGNED", "u")
            .replace("INTEGER", "i")
            .replace("REAL", "f");
  return /^[ui](8|16|32|64)$|^f(32|64)$/.test(signal.kind)
    ? signal.kind
    : undefined;
}
export function validateGenerator(
  value: unknown,
): asserts value is SignalGenerator {
  if (!value || typeof value !== "object")
    throw new Error("信号生成方式无效。");
  const rule = value as Record<string, unknown>;
  if (rule.mode === "random") {
    if (
      typeof rule.min !== "string" ||
      typeof rule.max !== "string" ||
      !rule.min.trim() ||
      !rule.max.trim() ||
      !Number.isFinite(Number(rule.min)) ||
      !Number.isFinite(Number(rule.max)) ||
      Number(rule.min) > Number(rule.max)
    )
      throw new Error("随机范围须为有效数值且下限不大于上限。");
  } else if (rule.mode === "function") {
    if (
      typeof rule.code !== "string" ||
      !rule.code.trim() ||
      new TextEncoder().encode(rule.code).length > 8192
    )
      throw new Error("自定义函数须为 1–8192 字节。");
  } else throw new Error("未知的信号生成方式。");
}
export function generatorLabel(
  item: SendCase,
  key: string,
  fallback = "",
): string {
  if (item.scenario?.tracks[key])
    return `场景 · ${item.scenario.stages.length} 阶段`;
  const rule = item.generators?.[key];
  return rule?.mode === "random"
    ? `随机 [${rule.min}, ${rule.max}]`
    : rule?.mode === "function"
      ? "自定义函数"
      : (item.signals[key] ?? fallback);
}
export function generatorTarget(
  signal: CaseSignal,
  rule: GeneratorRule,
): GeneratorTarget {
  const kind = numericKind(signal);
  if (!kind)
    throw new Error(
      `信号「${signal.name}」仅支持常量，动态模式需要数值或布尔类型。`,
    );
  return {
    id: signal.pma?.id ?? signal.key,
    name: signal.name,
    fieldId: signal.pma
      ? (signal.pma.payloadFieldId ?? "payload")
      : signal.field!.id,
    kind,
    byteOffset: signal.pma
      ? Math.max(0, signal.pma.offset - (signal.pma.baseOffset ?? 35))
      : 0,
    bit: signal.pma?.bit ?? 0,
    endian: signal.pma
      ? (signal.pma.endian ?? "be")
      : (signal.field?.endian ?? "le"),
    defaultValue: signal.defaultValue,
    rule,
  };
}
