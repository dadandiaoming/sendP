import { translate as tr, locale } from "./language";
import { RecordingControl, type useRecordingOptions } from "./RecordingOptions";
import { useState } from "react";
import type { SendHistoryEntry } from "./sendHistory";
import { base64Bytes, originalHistoryBytes } from "./sendHistory";
import { hex } from "./types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@/components/ui/select";
export default function SendHistoryPanel({
  recording,
  entries,
  warning,
  clear,
  restore,
  exportEntry,
}: {
  recording?: ReturnType<typeof useRecordingOptions>;
  entries: SendHistoryEntry[];
  warning: string;
  clear: () => void;
  restore: (entry: SendHistoryEntry) => void;
  exportEntry: (entry: SendHistoryEntry) => void;
}) {
  const [query, setQuery] = useState("");
  const visible = entries.filter((e) =>
    `${e.connection} ${e.caseName ?? ""} ${e.trainNumber ?? ""}`
      .toLowerCase()
      .includes(query.toLowerCase()),
  );
  return (
    <section className="panel send-history-panel">
      <div className="panel-heading">
        <h2>{tr("发送历史")}</h2>
        <Button
          variant="outline"
          disabled={!entries.length && !warning}
          onClick={clear}
        >
          {tr("清空当前项目历史")}
        </Button>
      </div>
      {recording && <RecordingControl recording={recording} />}
      <div className="history-toolbar">
        <Input
          aria-label={tr("搜索发送历史")}
          placeholder={tr("搜索用例、地址或列车")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <span>
          {tr(
            "最多 50 条执行记录，约 4 MiB 上限；每个地址保留本轮最后一帧，本地保存。",
          )}
        </span>
      </div>
      {warning && (
        <p role="alert" className="console-error">
          {warning}
        </p>
      )}
      {!visible.length && (
        <div className="console-empty">
          {entries.length
            ? tr("没有匹配的发送记录。")
            : tr("暂无实际发送记录。启动用例后，成功写入的内容会出现在这里。")}
        </div>
      )}
      {visible.map((entry) => (
        <HistoryRecord
          key={entry.id}
          entry={entry}
          restore={restore}
          exportEntry={exportEntry}
        />
      ))}
    </section>
  );
}
function HistoryRecord({
  entry,
  restore,
  exportEntry,
}: {
  entry: SendHistoryEntry;
  restore: (e: SendHistoryEntry) => void;
  exportEntry: (e: SendHistoryEntry) => void;
}) {
  const isJsonEntry =
    entry.payload?.mode === "json" || entry.payload?.mode === "kafka-signals";
  const [format, setFormat] = useState(isJsonEntry ? "text" : "original");
  const [expanded, setExpanded] = useState(false);
  let preview = "",
    error = "";
  if (expanded)
    try {
      const bytes =
        format === "wire"
          ? base64Bytes(entry.wireBase64)
          : originalHistoryBytes(entry);
      preview =
        format === "text"
          ? new TextDecoder().decode(new Uint8Array(bytes.slice(0, 4096))) +
            (bytes.length > 4096 ? "\n（仅展示前 4096 字节）" : "")
          : hex(bytes.slice(0, 4096));
    } catch {
      error = "此条记录无法解码，请导出网络内容核对。";
    }
  const names = {
    case: "用例发送",
    debug: "旧版手动发送",
    reply: "自动回复",
    replay: "旧版回放",
  };
  return (
    <details className="history-record" open={expanded}>
      <summary
        onClick={(e) => {
          e.preventDefault();
          setExpanded((open) => !open);
        }}
      >
        <strong>{entry.caseName || entry.connection}</strong>
        <span>
          {names[entry.source]} · {entry.connection}
          {entry.trainNumber ? ` · 列车 ${entry.trainNumber}` : ""}
        </span>
        <span>
          {entry.wireLength.toLocaleString()} {tr("B · 写入")} {entry.writes}{" "}
          {tr("次 ·")}{" "}
          {new Date(entry.time).toLocaleString(locale(), { hour12: false })}
        </span>
      </summary>
      <div className="history-content">
        <div className="row">
          <label>
            {tr("查看内容")}{" "}
            <Select value={format} onValueChange={setFormat}>
              <SelectTrigger
                aria-label={`历史内容 ${entry.id}`}
                className="w-fit"
              >
                {format === "text"
                  ? tr("UTF-8 JSON 文本")
                  : format === "wire"
                    ? tr("实际网络 HEX（含封装）")
                    : tr("原始报文 HEX（封装前）")}
              </SelectTrigger>
              <SelectContent>
                {isJsonEntry && (
                  <SelectItem value="text">{tr("UTF-8 JSON 文本")}</SelectItem>
                )}
                <SelectItem value="original">
                  {tr("原始报文 HEX（封装前）")}
                </SelectItem>
                <SelectItem value="wire">
                  {tr("实际网络 HEX（含封装）")}
                </SelectItem>
              </SelectContent>
            </Select>
          </label>
          <Button variant="outline" onClick={() => restore(entry)}>
            {entry.payload && !entry.payload.packet.generators?.length
              ? tr("恢复发送配置")
              : tr("恢复原始 HEX")}
          </Button>
          <Button variant="outline" onClick={() => exportEntry(entry)}>
            {tr("导出完整记录")}
          </Button>
        </div>
        {error ? <p role="alert">{error}</p> : <pre>{preview}</pre>}
        <p className="help-text">
          {tr("显示前 4096 字节；导出含完整网络内容（wireBase64）。")}
          {entry.transmitFormat === "base64-line"
            ? tr("此地址使用 Base64 单行 + LF，原始报文视图已解码。")
            : tr("此地址发送原始字节。")}
          {tr(
            "含动态生成的记录恢复为该次原始 HEX，函数配置保留在用例及导出记录中。恢复只填入编辑器，不自动发送。",
          )}
        </p>
      </div>
    </details>
  );
}
