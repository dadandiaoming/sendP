import { translate as tr } from "./language";
import type { CaseSignal } from "./projectModel";
import type { SignalGenerator } from "./signalGenerators";
import {
  functionExamples,
  isBooleanSignal,
  numericKind,
  timeFunctions,
} from "./signalGenerators";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
export default function SignalGeneratorEditor({
  signal,
  value,
  rule,
  disabled,
  change,
}: {
  signal: CaseSignal;
  value: string;
  rule?: SignalGenerator;
  disabled: boolean;
  change: (value: string, rule?: SignalGenerator) => void;
}) {
  const label = `${signal.name} ${signal.key}`;
  const mode = rule?.mode ?? "constant";
  const boolean = isBooleanSignal(signal);
  return (
    <div className="signal-generator-editor">
      <Select
        disabled={disabled}
        value={mode}
        onValueChange={(next) => {
          change(
            value,
            next === "random"
              ? {
                  mode: "random",
                  min: "0",
                  max: boolean ? "1" : "100",
                }
              : next === "function"
                ? { mode: "function", code: "return index % 2;" }
                : undefined,
          );
        }}
      >
        <SelectTrigger aria-label={`生成方式 ${label}`} className="w-full">
          {mode === "constant"
            ? tr("常量值")
            : mode === "random"
              ? tr("随机值")
              : tr("函数生成")}
        </SelectTrigger>
        <SelectContent position="popper" align="start">
          <SelectItem value="constant">{tr("常量值")}</SelectItem>
          <SelectItem value="random" disabled={!numericKind(signal)}>
            {tr("随机值")}
          </SelectItem>
          <SelectItem value="function" disabled={!numericKind(signal)}>
            {tr("函数生成")}
          </SelectItem>
        </SelectContent>
      </Select>
      {!rule && boolean && (
        <>
          <Select
            disabled={disabled}
            value={value === "0" || value === "1" ? value : ""}
            onValueChange={(next) => change(next)}
          >
            <SelectTrigger
              aria-label={`发送值 ${label}`}
              className="w-full"
              aria-invalid={value !== "0" && value !== "1"}
            >
              {value === "0" || value === "1" ? value : tr("请选择 0 或 1")}
            </SelectTrigger>
            <SelectContent position="popper" align="start">
              <SelectItem value="0">0</SelectItem>
              <SelectItem value="1">1</SelectItem>
            </SelectContent>
          </Select>
          <small>{tr("布尔常量只能为 0 或 1。")}</small>
        </>
      )}
      {!rule && !boolean && (
        <Input
          aria-label={`发送值 ${label}`}
          disabled={disabled}
          value={value}
          onChange={(e) => change(e.target.value)}
        />
      )}
      {rule?.mode === "random" && (
        <div className="generator-range">
          <Input
            aria-label={`随机下限 ${label}`}
            disabled={disabled}
            value={rule.min}
            onChange={(e) => change(value, { ...rule, min: e.target.value })}
          />
          <span>{tr("至")}</span>
          <Input
            aria-label={`随机上限 ${label}`}
            disabled={disabled}
            value={rule.max}
            onChange={(e) => change(value, { ...rule, max: e.target.value })}
          />
          <small>{tr("整数含上下限；每帧独立生成。")}</small>
        </div>
      )}
      {rule?.mode === "function" && (
        <>
          <Select
            disabled={disabled}
            value=""
            onValueChange={(picked) => {
              const code = picked.startsWith("time:")
                ? `return ${picked.slice(5)}();`
                : functionExamples[Number(picked)]?.code;
              if (code) change(value, { mode: "function", code });
            }}
          >
            <SelectTrigger aria-label={`函数示例 ${label}`} className="w-full">
              {tr("插入示例 / 时间函数")}
            </SelectTrigger>
            <SelectContent position="popper" align="start">
              {timeFunctions.map((name) => (
                <SelectItem key={name} value={`time:${name}`}>
                  {tr("获取当前时间 ·")} {name}
                </SelectItem>
              ))}
              {functionExamples.map((x, i) => (
                <SelectItem key={x.name} value={String(i)}>
                  {x.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Textarea
            aria-label={`自定义函数 ${label}`}
            disabled={disabled}
            rows={5}
            maxLength={8192}
            spellCheck={false}
            value={rule.code}
            onChange={(e) =>
              change(value, { mode: "function", code: e.target.value })
            }
          />
          <small>
            {tr(
              "Rhai 脚本，可定义 fn 函数，须返回数值或布尔值。index 从 0 开始；可用 seq、elapsedMs、timestamp、defaultValue。",
            )}
          </small>
        </>
      )}
    </div>
  );
}
