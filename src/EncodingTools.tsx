import { translate as tr } from "./language";
import { useState } from "react";
import { ArrowLeftRight, Copy, Binary, Code2 } from "lucide-react";
import {
  encodeBase64,
  decodeBase64,
  convertRadix,
} from "./encodingConversions";
import type { ByteFormat } from "./encodingConversions";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@/components/ui/select";
export default function EncodingTools() {
  const [mode, setMode] = useState<"encode" | "decode">("encode"),
    [format, setFormat] = useState<ByteFormat>("text");
  const [input, setInput] = useState(""),
    [result, setResult] = useState(""),
    [error, setError] = useState("");
  const [value, setValue] = useState(""),
    [from, setFrom] = useState(10),
    [to, setTo] = useState(16),
    [converted, setConverted] = useState(""),
    [numberError, setNumberError] = useState("");
  const [message, setMessage] = useState("");
  const reset = () => {
    setResult("");
    setError("");
    setMessage("");
  };
  const resetNumber = () => {
    setConverted("");
    setNumberError("");
    setMessage("");
  };
  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setMessage("已复制结果");
    } catch {
      setMessage("复制失败，请在结果框中选择并复制。");
    }
  }
  const bases = Array.from({ length: 15 }, (_, i) => i + 2);
  return (
    <div className="encoding-tools">
      <p className="help-text">
        {tr(
          "本地转换，不发送网络请求。Base64 支持 UTF-8 文本和二进制 HEX；进制转换使用精确整数计算。",
        )}
      </p>
      <section className="panel encoding-tool" aria-labelledby="base64-title">
        <div className="panel-heading">
          <div>
            <Code2 size={18} />
            <h2 id="base64-title">{tr("Base64 编码 / 解码")}</h2>
          </div>
          <span className="subtle">{tr("原始数据最多 1 MiB")}</span>
        </div>
        <div className="encoding-tool-body">
          <div className="console-form-grid">
            <label>
              {tr("操作")}
              <Select
                value={mode}
                onValueChange={(next) => {
                  setMode(next as typeof mode);
                  reset();
                }}
              >
                <SelectTrigger
                  aria-label={tr("Base64 操作")}
                  className="w-full"
                >
                  {mode === "encode" ? tr("编码为 Base64") : tr("解码 Base64")}
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="encode">{tr("编码为 Base64")}</SelectItem>
                  <SelectItem value="decode">{tr("解码 Base64")}</SelectItem>
                </SelectContent>
              </Select>
            </label>
            <label>
              {mode === "encode" ? tr("输入格式") : tr("解码输出格式")}
              <Select
                value={format}
                onValueChange={(next) => {
                  setFormat(next as ByteFormat);
                  reset();
                }}
              >
                <SelectTrigger
                  aria-label={tr("Base64 数据格式")}
                  className="w-full"
                >
                  {format === "text" ? tr("UTF-8 文本") : tr("HEX 字节")}
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="text">{tr("UTF-8 文本")}</SelectItem>
                  <SelectItem value="hex">{tr("HEX 字节")}</SelectItem>
                </SelectContent>
              </Select>
            </label>
          </div>
          <div className="encoding-text-grid">
            <label>
              {mode === "encode" ? tr("原始内容") : tr("Base64 内容")}
              <Textarea
                aria-label={tr("Base64 输入")}
                spellCheck={false}
                rows={7}
                maxLength={2097152}
                value={input}
                onChange={(e) => {
                  setInput(e.target.value);
                  reset();
                }}
                placeholder={
                  mode === "decode"
                    ? tr("输入 Base64，允许空格和换行")
                    : format === "text"
                      ? tr("输入中文、英文或其他 UTF-8 文本")
                      : tr("例如 AA AB AC 00 0A FF")
                }
              />
            </label>
            <label>
              {tr("转换结果")}
              <Textarea
                aria-label={tr("Base64 结果")}
                spellCheck={false}
                rows={7}
                readOnly
                value={result}
                placeholder={tr("转换后显示结果")}
              />
            </label>
          </div>
          {error && (
            <p className="error-text" role="alert">
              {error}
            </p>
          )}
          <div className="row encoding-actions">
            <Button
              onClick={() => {
                reset();
                try {
                  setResult(
                    mode === "encode"
                      ? encodeBase64(input, format)
                      : decodeBase64(input, format),
                  );
                } catch (e) {
                  setError(e instanceof Error ? e.message : String(e));
                }
              }}
            >
              {mode === "encode" ? tr("Base64 编码") : tr("Base64 解码")}
            </Button>
            <Button
              variant="outline"
              disabled={!result}
              onClick={() => void copy(result)}
            >
              <Copy size={14} />
              {tr("复制 Base64 结果")}
            </Button>
            <Button
              variant="outline"
              onClick={() => {
                setInput("");
                reset();
              }}
            >
              {tr("清空 Base64")}
            </Button>
          </div>
          <p className="help-text">
            {tr(
              "标准 Base64 字母表（+/），编码不折行。解码接受省略的末尾补位；二进制内容请选择 HEX。",
            )}
          </p>
        </div>
      </section>
      <section className="panel encoding-tool" aria-labelledby="radix-title">
        <div className="panel-heading">
          <div>
            <Binary size={18} />
            <h2 id="radix-title">{tr("2～16 进制互转")}</h2>
          </div>
          <span className="subtle">{tr("整数 · 最多 4096 位输入")}</span>
        </div>
        <div className="encoding-tool-body">
          <div className="console-form-grid">
            <label>
              {tr("来源进制")}
              <Select
                value={String(from)}
                onValueChange={(next) => {
                  setFrom(Number(next));
                  resetNumber();
                }}
              >
                <SelectTrigger aria-label={tr("来源进制")} className="w-full">
                  {from} {tr("进制")}
                </SelectTrigger>
                <SelectContent>
                  {bases.map((n) => (
                    <SelectItem key={n} value={String(n)}>
                      {n} {tr("进制")}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </label>
            <label>
              {tr("目标进制")}
              <Select
                value={String(to)}
                onValueChange={(next) => {
                  setTo(Number(next));
                  resetNumber();
                }}
              >
                <SelectTrigger aria-label={tr("目标进制")} className="w-full">
                  {to} {tr("进制")}
                </SelectTrigger>
                <SelectContent>
                  {bases.map((n) => (
                    <SelectItem key={n} value={String(n)}>
                      {n} {tr("进制")}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </label>
          </div>
          <div className="encoding-text-grid">
            <label>
              {tr("输入整数")}
              <Textarea
                aria-label={tr("进制转换输入")}
                rows={4}
                spellCheck={false}
                maxLength={4100}
                value={value}
                onChange={(e) => {
                  setValue(e.target.value);
                  resetNumber();
                }}
                placeholder={tr("例如 255、-255、FF 或 0xFF")}
              />
            </label>
            <label>
              {tr("转换结果")}
              <Textarea
                aria-label={tr("进制转换结果")}
                rows={4}
                spellCheck={false}
                readOnly
                value={converted}
                placeholder={tr("转换后显示结果")}
              />
            </label>
          </div>
          {numberError && (
            <p className="error-text" role="alert">
              {numberError}
            </p>
          )}
          <div className="row encoding-actions">
            <Button
              onClick={() => {
                resetNumber();
                try {
                  setConverted(convertRadix(value, from, to));
                } catch (e) {
                  setNumberError(e instanceof Error ? e.message : String(e));
                }
              }}
            >
              {tr("转换进制")}
            </Button>
            <Button
              variant="outline"
              onClick={() => {
                setFrom(to);
                setTo(from);
                if (converted) setValue(converted);
                resetNumber();
              }}
            >
              <ArrowLeftRight size={14} />
              {tr("交换进制")}
            </Button>
            <Button
              variant="outline"
              disabled={!converted}
              onClick={() => void copy(converted)}
            >
              <Copy size={14} />
              {tr("复制进制结果")}
            </Button>
            <Button
              variant="outline"
              onClick={() => {
                setValue("");
                resetNumber();
              }}
            >
              {tr("清空进制输入")}
            </Button>
          </div>
          <p className="help-text">
            {tr(
              "支持正负数和超大整数，字母不区分大小写；2/8/16 进制可带 0b/0o/0x 前缀。不支持小数或科学计数法，结果不保留前导零。",
            )}
          </p>
        </div>
      </section>
      <p className="encoding-copy-status" role="status">
        {message}
      </p>
    </div>
  );
}
