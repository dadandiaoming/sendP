import { translate as tr } from "./language";
import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { BitOffsetWarning } from "./pointImport";
import { Button } from "@/components/ui/button";

const PAGE_SIZE = 50;
export default function SignalBitOffsetWarnings({
  warnings,
  file,
  sheet,
}: {
  warnings: BitOffsetWarning[];
  file: string;
  sheet: string;
}) {
  const [page, setPage] = useState(0);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState("");
  if (!warnings.length) return null;
  const current = Math.min(page, Math.ceil(warnings.length / PAGE_SIZE) - 1);
  return (
    <section className="point-bit-warnings" aria-label={tr("非零位偏移警告")}>
      <h4>
        {tr("位偏移非零，请核对后再导入 ·")} {warnings.length} {tr("个信号")}
      </h4>
      <p role="alert">
        {tr(
          "本工具对 UNSIGNED8、UNSIGNED16、UNSIGNED32、INTEGER8、INTEGER16、INTEGER32 等非布尔数值类型按完整字节编码，位偏移应为 0。以下信号的 Excel 位偏移不为 0，导入后将忽略原位偏移并按 0 编码；请确认这符合你的协议。此警告本身不阻止导入，原始 Excel 不会被修改。",
        )}
      </p>
      <div
        className="point-preview"
        tabIndex={0}
        aria-label={tr("非零位偏移信号表，可滚动")}
      >
        <table>
          <thead>
            <tr>
              {[
                "Excel行号",
                "VID",
                tr("信号名称"),
                tr("类型"),
                "包ID",
                "Excel字节偏移",
                "原位偏移",
                "编码位偏移",
              ].map((label) => (
                <th scope="col" key={label}>
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {warnings
              .slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE)
              .map((w) => (
                <tr key={`${w.row}/${w.vid}`}>
                  <td>{w.row}</td>
                  <td>{w.vid}</td>
                  <td>{w.name || "—"}</td>
                  <td>{w.kind}</td>
                  <td>{w.packageId || "—"}</td>
                  <td>{w.byteOffset}</td>
                  <td>{w.bitOffset}</td>
                  <td>0</td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>
      <div className="point-import-actions">
        <span aria-live="polite">
          {tr("第")} {current * PAGE_SIZE + 1}–
          {Math.min((current + 1) * PAGE_SIZE, warnings.length)} {tr("行 / 共")}{" "}
          {warnings.length} {tr("行")}
        </span>
        <Button
          variant="outline"
          disabled={!current}
          onClick={() => setPage(current - 1)}
        >
          {tr("上一页")}
        </Button>
        <Button
          variant="outline"
          disabled={(current + 1) * PAGE_SIZE >= warnings.length}
          onClick={() => setPage(current + 1)}
        >
          {tr("下一页")}
        </Button>
        <Button
          variant="outline"
          disabled={saving}
          onClick={async () => {
            setSaving(true);
            setStatus("");
            try {
              const path = await invoke<string | null>("export_document", {
                name: `${file.replace(/\.[^.]+$/, "")}-非零位偏移警告.json`,
                content: JSON.stringify(
                  { sourceFile: file, sheet, count: warnings.length, warnings },
                  null,
                  2,
                ),
              });
              if (path) setStatus(`${tr("已保存：")}${path}`);
            } catch (e) {
              setStatus(`导出失败：${String(e)}`);
            } finally {
              setSaving(false);
            }
          }}
        >
          {saving ? tr("导出中…") : tr("导出全部警告明细")}
        </Button>
      </div>
      {status && <p role="status">{status}</p>}
    </section>
  );
}
