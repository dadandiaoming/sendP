import { translate as tr } from "./language";
import { useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { LocationConflict } from "./pointImport";
import { Button } from "@/components/ui/button";

const PAGE_SIZE = 50;

export default function SignalImportConflicts({
  conflicts,
  file,
  sheet,
  category = "location",
}: {
  conflicts: LocationConflict[];
  file: string;
  sheet: string;
  category?: "location" | "default";
}) {
  const [page, setPage] = useState(0);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState("");
  const rows = useMemo(
    () =>
      conflicts.flatMap((c, groupIndex) =>
        c.signals.map((signal) => ({ ...c, signal, groupIndex })),
      ),
    [conflicts],
  );
  if (!conflicts.length) return null;
  const defaults = category === "default";
  return (
    <section
      className={`point-conflicts ${defaults ? "point-default-warnings" : ""}`}
      aria-label={defaults ? tr("默认值冲突明细") : tr("位置冲突明细")}
    >
      <h4>
        {defaults
          ? tr("默认值提示（已按 0 处理，可应用）")
          : tr("位置重复，不能导入")}
      </h4>
      {defaults ? (
        <p role="status">
          {tr("工作表「")}
          {sheet}
          {tr("」中有")} {conflicts.length} {tr("组默认值提示，涉及")}{" "}
          {rows.length}{" "}
          {tr(
            "行信号。不同分包复用了同一载荷位置时，建议填写包 ID 筛选后重新检查；相同分包内的冲突请核对源表。黄色单元格标记位置和默认值；冲突位已按 0 处理，不计为错误，以下列出全部明细，不受前 100 条文字错误限制。",
          )}
        </p>
      ) : (
        <p role="alert">
          {tr("工作表「")}
          {sheet}
          {tr("」中有")} {conflicts.length} {tr("组重复位置，涉及")}{" "}
          {rows.length}{" "}
          {tr(
            "行信号。同一包 ID 下，UNSIGNED8/16/32、INTEGER8/16/32 的字节偏移不能重复，不考虑位偏移。其他类型继续按包 ID、字节偏移和位偏移检查位置重复；默认值相同也不能重复。请修正 Excel 后重新选择文件并检查。",
          )}
        </p>
      )}
      <p className="help-text">
        {defaults
          ? tr("字节和位列展示发生冲突的实际位置；默认值保留 Excel 原文。")
          : tr("以下字节 / 位偏移均为源 Excel 中的值，空白位偏移按 0 校验。")}
      </p>
      <div
        className="point-preview"
        tabIndex={0}
        aria-label={tr("冲突信号表，可滚动")}
      >
        <table>
          <thead>
            <tr>
              {[
                "冲突依据",
                "包 ID",
                "字节偏移",
                tr("位偏移"),
                "VID",
                tr("Excel 行号"),
                tr("信号名称"),
                tr("类型"),
                tr("默认值"),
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
              .map(
                ({
                  packageId,
                  byteOffset,
                  bitOffset,
                  byteOnly,
                  signal,
                  signals,
                  groupIndex,
                }) => (
                  <tr
                    key={`${groupIndex}/${byteOnly ? "byte" : "bit"}/${packageId}/${byteOffset}/${bitOffset}/${signal.row}`}
                  >
                    <td>
                      {defaults
                        ? signals.length === 1
                          ? tr("默认值无效，已置0")
                          : tr("默认位值冲突，已置0")
                        : byteOnly
                          ? tr("整数起始字节重复")
                          : tr("字节/位位置重复")}
                    </td>
                    <td>{signal.packageId ?? packageId}</td>
                    <td data-conflict-cell="true">{byteOffset}</td>
                    <td data-conflict-cell="true">
                      {defaults
                        ? bitOffset
                        : (signal.rawBitOffset ?? String(bitOffset))}
                    </td>
                    <td>{signal.vid || "（空）"}</td>
                    <td>{signal.row}</td>
                    <td>{signal.name || "—"}</td>
                    <td>{signal.kind || "（空）"}</td>
                    <td data-conflict-cell={defaults ? "true" : undefined}>
                      {signal.defaultValue || "（空）"}
                    </td>
                  </tr>
                ),
              )}
          </tbody>
        </table>
      </div>
      <div className="point-import-actions">
        <span aria-live="polite">
          {tr("第")} {page * PAGE_SIZE + 1}–
          {Math.min((page + 1) * PAGE_SIZE, rows.length)} {tr("行 / 共")}{" "}
          {rows.length} {tr("行")}
        </span>
        <Button
          variant="outline"
          disabled={page === 0}
          onClick={() => setPage(page - 1)}
        >
          {tr("上一页")}
        </Button>
        <Button
          variant="outline"
          disabled={(page + 1) * PAGE_SIZE >= rows.length}
          onClick={() => setPage(page + 1)}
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
                name: `${file.replace(/\.[^.]+$/, "")}-${defaults ? "默认值冲突" : "位置冲突"}.json`,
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
              if (path) setStatus(`${tr("已保存：")}${path}`);
            } catch (e) {
              setStatus(`导出失败：${String(e)}`);
            } finally {
              setSaving(false);
            }
          }}
        >
          {saving ? tr("导出中…") : tr("导出全部冲突明细")}
        </Button>
      </div>
      {status && <p role="status">{status}</p>}
    </section>
  );
}
