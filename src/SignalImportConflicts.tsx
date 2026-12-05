import { useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { LocationConflict } from "./pointImport";
import { Button } from "@/components/ui/button";

const PAGE_SIZE = 50;

export default function SignalImportConflicts({
  conflicts,
  file,
  sheet,
}: {
  conflicts: LocationConflict[];
  file: string;
  sheet: string;
}) {
  const [page, setPage] = useState(0);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState("");
  const rows = useMemo(
    () =>
      conflicts.flatMap((c) => c.signals.map((signal) => ({ ...c, signal }))),
    [conflicts],
  );
  if (!conflicts.length) return null;
  return (
    <section className="point-conflicts" aria-label="位置冲突明细">
      <h4>位置重复，不能导入</h4>
      <p role="alert">
        工作表「{sheet}」中有 {conflicts.length} 组重复位置，涉及 {rows.length}{" "}
        行信号。相同包
        ID、相同字节偏移下，位偏移必须不同；默认值相同也不能重复。 请修正 Excel
        后重新选择文件并检查。
      </p>
      <p className="help-text">
        以下字节 / 位偏移均为源 Excel 中的值，空白位偏移按 0 校验。
      </p>
      <div
        className="point-preview"
        tabIndex={0}
        aria-label="冲突信号表，可滚动"
      >
        <table>
          <thead>
            <tr>
              {[
                "包 ID",
                "字节偏移",
                "位偏移",
                "VID",
                "Excel 行号",
                "信号名称",
                "类型",
                "默认值",
              ].map((label) => (
                <th scope="col" key={label}>
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows
              .slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)
              .map(({ packageId, byteOffset, bitOffset, signal }) => (
                <tr key={signal.row}>
                  <td>{packageId}</td>
                  <td>{byteOffset}</td>
                  <td>{bitOffset}</td>
                  <td>{signal.vid || "（空）"}</td>
                  <td>{signal.row}</td>
                  <td>{signal.name || "—"}</td>
                  <td>{signal.kind || "（空）"}</td>
                  <td>{signal.defaultValue || "（空）"}</td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>
      <div className="point-import-actions">
        <span aria-live="polite">
          第 {page * PAGE_SIZE + 1}–
          {Math.min((page + 1) * PAGE_SIZE, rows.length)} 行 / 共 {rows.length}{" "}
          行
        </span>
        <Button
          variant="outline"
          disabled={page === 0}
          onClick={() => setPage(page - 1)}
        >
          上一页
        </Button>
        <Button
          variant="outline"
          disabled={(page + 1) * PAGE_SIZE >= rows.length}
          onClick={() => setPage(page + 1)}
        >
          下一页
        </Button>
        <Button
          variant="outline"
          disabled={saving}
          onClick={async () => {
            setSaving(true);
            setStatus("");
            try {
              const path = await invoke<string | null>("export_document", {
                name: `${file.replace(/\.[^.]+$/, "")}-位置冲突.json`,
                content: JSON.stringify(
                  {
                    sourceFile: file,
                    sheet,
                    conflictCount: conflicts.length,
                    affectedRows: rows.length,
                    conflicts,
                  },
                  null,
                  2,
                ),
              });
              if (path) setStatus(`已保存：${path}`);
            } catch (e) {
              setStatus(`导出失败：${String(e)}`);
            } finally {
              setSaving(false);
            }
          }}
        >
          {saving ? "导出中…" : "导出全部冲突明细"}
        </Button>
      </div>
      {status && <p role="status">{status}</p>}
    </section>
  );
}
