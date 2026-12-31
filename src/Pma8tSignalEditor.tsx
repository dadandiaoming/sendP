import { translate as tr } from "./language";
import { usePointCatalog } from "./usePointCatalog";
import type { Template } from "./types";
import { useEffect, useMemo, useRef, useState } from "react";
import { hex } from "./types";
import {
  defaultPayload,
  defaultSignalValue,
  payloadBytes,
  resetSignalValue,
  setSignalValue,
  signalValue,
} from "./pma8tSignals";
import type { Pma8tSignal } from "./pma8tSignals";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@/components/ui/select";

export default function Pma8tSignalEditor({
  value,
  onChange,
  template,
  onDelete,
  locked = false,
}: {
  value: string;
  template: Template;
  onChange: (value: string) => void;
  onDelete?: (ids: string[]) => Promise<void>;
  locked?: boolean;
}) {
  const catalog = usePointCatalog(template);
  const signals = catalog.signals;
  const loadError = catalog.error;
  const defaults = catalog.table?.defaultPayloadHex ?? defaultPayload();
  const [search, setSearch] = useState("");
  const [system, setSystem] = useState("");
  const [page, setPage] = useState(0);
  const [selectedRows, setSelectedRows] = useState<Set<number>>(new Set());
  const [selectedOnly, setSelectedOnly] = useState(false);
  const [changedOnly, setChangedOnly] = useState(false);
  const [restoreAll, setRestoreAll] = useState(false);
  const [editing, setEditing] = useState<Pma8tSignal | null>(null);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const pageCheckbox = useRef<HTMLInputElement>(null);
  useEffect(() => {
    setConfirmDelete(false);
  }, [selectedRows, search, system]);
  const systems = useMemo(
    () => [...new Set(signals.map((signal) => signal.system))],
    [signals],
  );
  const decoded = useMemo(() => {
    try {
      return { bytes: payloadBytes(value), error: "" };
    } catch (error) {
      return { bytes: new Uint8Array(), error: String(error) };
    }
  }, [value]);
  const changedRows = useMemo(() => {
    const changed = new Set<number>();
    if (decoded.error) return changed;
    for (const signal of signals) {
      try {
        if (
          signalValue(decoded.bytes, signal) !==
          defaultSignalValue(signal, defaults)
        )
          changed.add(signal.row);
      } catch {
        /* A malformed short payload is reported in each affected row. */
      }
    }
    return changed;
  }, [decoded, signals, defaults]);
  const filtered = useMemo(() => {
    const needle = search.toLowerCase().trim();
    return signals.filter(
      (signal) =>
        (!system || signal.system === system) &&
        (!selectedOnly || selectedRows.has(signal.row)) &&
        (!changedOnly || changedRows.has(signal.row)) &&
        (!needle ||
          `${signal.id} ${signal.name} ${signal.description} ${signal.offset} ${signal.port}`
            .toLowerCase()
            .includes(needle)),
    );
  }, [
    signals,
    search,
    system,
    selectedOnly,
    selectedRows,
    changedOnly,
    changedRows,
  ]);
  const lastPage = Math.max(0, Math.ceil(filtered.length / 30) - 1);
  const currentPage = Math.min(page, lastPage);
  const pageSignals = filtered.slice(currentPage * 30, currentPage * 30 + 30);
  const selectedOnPage = pageSignals.filter((s) =>
    selectedRows.has(s.row),
  ).length;
  const canDelete = !!template.signalTable && !!onDelete;
  useEffect(() => {
    if (pageCheckbox.current)
      pageCheckbox.current.indeterminate =
        selectedOnPage > 0 && selectedOnPage < pageSignals.length;
  }, [selectedOnPage, pageSignals.length]);
  async function deleteSelected() {
    if (!onDelete || locked || deleting || !selectedRows.size) return;
    setDeleting(true);
    setError("");
    try {
      await onDelete(
        signals.filter((s) => selectedRows.has(s.row)).map((s) => s.id),
      );
    } catch (e) {
      setError(String(e));
    } finally {
      setDeleting(false);
      setConfirmDelete(false);
    }
  }
  function read(signal: Pma8tSignal) {
    try {
      return String(signalValue(decoded.bytes, signal));
    } catch {
      return "超出载荷范围";
    }
  }
  return (
    <details className="pma8t-editor" open>
      <summary>
        {template.signalTable?.name ?? "PMA8T 全量信号"} ·{" "}
        {signals.length || "加载中"}
      </summary>
      <p className="help-text">
        {tr(
          "筛选并勾选需要调试的信号，修改后点击“应用到载荷”。未修改的信号使用模板默认值。 勾选与筛选只用于编辑，发送时始终保留完整全量载荷。",
        )}
      </p>
      <p className="help-text">
        {tr(
          "数值按项目点表的字节序和偏移编码，布尔位以最低位为 bit 0。默认载荷取自",
        )}
        {template.signalTable
          ? `「${template.signalTable.sourceFile}」/「${template.signalTable.sheet}」`
          : tr("内置PMA8T点表")}
        {tr("，长度")} {catalog.table?.source.payloadLength ?? 13904}{" "}
        {tr("字节。校验算法请在报文结构中配置。")}
      </p>
      <div className="row">
        <Input
          aria-label={tr("搜索全量信号")}
          value={search}
          placeholder={tr("信号名称、VID、字节偏移或端口")}
          onChange={(e) => {
            setSearch(e.target.value);
            setPage(0);
          }}
        />
        <Select
          value={system || "all"}
          onValueChange={(value) => {
            setSystem(value === "all" ? "" : value);
            setPage(0);
          }}
        >
          <SelectTrigger aria-label={tr("筛选子系统")} className="w-[200px]">
            {system || tr("全部子系统")}
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{tr("全部子系统")}</SelectItem>
            {systems.map((system) => (
              <SelectItem key={system} value={system || "all"}>
                {system}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="row pma8t-filters">
        <label className="check-label">
          <input
            type="checkbox"
            checked={selectedOnly}
            onChange={(e) => {
              setSelectedOnly(e.target.checked);
              setPage(0);
            }}
          />
          {tr("仅看已选（")}
          {selectedRows.size}）
        </label>
        <label className="check-label">
          <input
            type="checkbox"
            checked={changedOnly}
            onChange={(e) => {
              setChangedOnly(e.target.checked);
              setPage(0);
            }}
          />
          {tr("仅看已修改（")}
          {changedRows.size}）
        </label>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!filtered.length || deleting}
          onClick={() =>
            setSelectedRows(
              (current) => new Set([...current, ...filtered.map((s) => s.row)]),
            )
          }
        >
          {tr("全选筛选结果（")}
          {filtered.length}）
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!selectedRows.size || deleting}
          onClick={() => {
            setSelectedRows(new Set());
            setSelectedOnly(false);
          }}
        >
          {tr("清空勾选")}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!changedRows.size}
          onClick={() => setRestoreAll(true)}
        >
          {tr("全部恢复默认值")}
        </Button>
      </div>
      {canDelete && (
        <div className="row pma8t-batch-actions">
          <span>
            {tr("已选")} {selectedRows.size} {tr("个信号，可跨页勾选。")}
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="text-destructive"
            disabled={!selectedRows.size || locked || deleting || !!loadError}
            onClick={() => {
              setEditing(null);
              setError("");
              setConfirmDelete(true);
            }}
          >
            {deleting
              ? tr("删除并保存中…")
              : `批量删除（${selectedRows.size}）`}
          </Button>
          {locked && <small>{tr("请先停止当前项目任务并关闭连接。")}</small>}
        </div>
      )}
      {confirmDelete && (
        <div
          className="pma8t-restore pma8t-delete-confirm"
          role="group"
          aria-label={tr("确认批量删除信号")}
        >
          <p>
            {tr("删除当前项目已选的")} {selectedRows.size}{" "}
            {tr(
              "个信号条目，并清理用例中的对应覆盖值和生成规则。载荷长度、默认字节及剩余信号偏移保持不变；可重新导入 Excel 恢复条目。",
            )}
          </p>
          {selectedRows.size === signals.length && (
            <p>
              {tr(
                "全部删除后将清除点表绑定，保留原始报文载荷，可重新导入其他 Excel。",
              )}
            </p>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="text-destructive"
            disabled={deleting || locked}
            onClick={() => void deleteSelected()}
          >
            {tr("确认删除")} {selectedRows.size} {tr("个信号")}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={deleting}
            onClick={() => setConfirmDelete(false)}
          >
            {tr("取消删除")}
          </Button>
        </div>
      )}
      {restoreAll && (
        <div
          className="pma8t-restore"
          role="group"
          aria-label={tr("确认恢复默认值")}
        >
          <span>
            {tr("将当前载荷恢复为初始模板默认值，覆盖本模板所有信号修改。")}
          </span>
          <Button
            type="button"
            size="sm"
            onClick={() => {
              onChange(defaults);
              setRestoreAll(false);
              setEditing(null);
              setError("");
            }}
          >
            {tr("确认恢复")}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setRestoreAll(false)}
          >
            {tr("取消")}
          </Button>
        </div>
      )}
      {(loadError || decoded.error) && (
        <p role="alert" className="error-text">
          {loadError || decoded.error}
        </p>
      )}
      <div className="pma8t-table-wrap">
        <table className="pma8t-table">
          <thead>
            <tr>
              <th>
                <input
                  ref={pageCheckbox}
                  type="checkbox"
                  aria-label={tr("选择本页全部信号")}
                  disabled={!pageSignals.length || deleting}
                  checked={
                    !!pageSignals.length &&
                    selectedOnPage === pageSignals.length
                  }
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setSelectedRows((current) => {
                      const next = new Set(current);
                      for (const signal of pageSignals) {
                        if (checked) next.add(signal.row);
                        else next.delete(signal.row);
                      }
                      return next;
                    });
                  }}
                />
              </th>
              <th>{tr("信号 / VID")}</th>
              <th>{tr("偏移 / 位")}</th>
              <th>{tr("类型")}</th>
              <th>{tr("默认值")}</th>
              <th>{tr("发送值")}</th>
              <th>{tr("状态")}</th>
              <th>{tr("操作")}</th>
            </tr>
          </thead>
          <tbody>
            {pageSignals.map((signal) => (
              <tr
                key={signal.row}
                className={changedRows.has(signal.row) ? "signal-changed" : ""}
              >
                <td>
                  <input
                    type="checkbox"
                    aria-label={`选择 ${signal.id}`}
                    disabled={deleting}
                    checked={selectedRows.has(signal.row)}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      setSelectedRows((current) => {
                        const rows = new Set(current);
                        if (checked) rows.add(signal.row);
                        else rows.delete(signal.row);
                        return rows;
                      });
                    }}
                  />
                </td>
                <td>
                  <strong>{signal.description || signal.name}</strong>
                  <small title={signal.name}>
                    {signal.id} · {signal.system} {tr("· 车厢")} {signal.car}
                  </small>
                </td>
                <td>
                  {signal.offset}
                  {signal.kind === "BOOLEAN1" ? ` / ${signal.bit}` : ""}
                </td>
                <td>{signal.kind}</td>
                <td>{defaultSignalValue(signal, defaults)}</td>
                <td>{read(signal)}</td>
                <td>
                  {changedRows.has(signal.row) ? tr("已修改") : tr("默认")}
                </td>
                <td>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={!!decoded.error}
                    onClick={() => {
                      setSelectedRows(
                        (current) => new Set([...current, signal.row]),
                      );
                      setEditing(signal);
                      setDraft(read(signal));
                      setError("");
                    }}
                  >
                    {tr("修改")}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={!!decoded.error || !changedRows.has(signal.row)}
                    aria-label={`恢复 ${signal.id} 默认值`}
                    onClick={() => {
                      try {
                        onChange(
                          hex(
                            Array.from(
                              resetSignalValue(decoded.bytes, signal, defaults),
                            ),
                          ),
                        );
                        setError("");
                      } catch (error) {
                        setError(String(error));
                      }
                    }}
                  >
                    {tr("恢复默认")}
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="row pma8t-pagination">
        <span>
          {tr("共")} {filtered.length} {tr("条 ·")} {currentPage + 1} /{" "}
          {lastPage + 1} {tr("页")}
        </span>
        <Button
          variant="outline"
          size="sm"
          disabled={!currentPage}
          onClick={() => setPage(currentPage - 1)}
        >
          {tr("上一页")}
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={currentPage >= lastPage}
          onClick={() => setPage(currentPage + 1)}
        >
          {tr("下一页")}
        </Button>
      </div>
      {!editing && error && (
        <p className="error-text" role="alert">
          {error}
        </p>
      )}
      {editing && (
        <form
          className="pma8t-edit-form"
          onSubmit={(e) => {
            e.preventDefault();
            try {
              const output = setSignalValue(decoded.bytes, editing, draft);
              onChange(hex(Array.from(output)));
              setEditing(null);
              setError("");
            } catch (error) {
              setError(String(error));
            }
          }}
        >
          <label>
            {editing.description || editing.name} {tr("· 默认值")}{" "}
            {defaultSignalValue(editing, defaults)} {tr("· 发送值")}
            <Input
              autoFocus
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
            />
          </label>
          {editing.note && <p className="help-text">{editing.note}</p>}
          <div className="row">
            <Button type="submit">{tr("应用到载荷")}</Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => setEditing(null)}
            >
              {tr("取消")}
            </Button>
          </div>
          {error && (
            <p className="error-text" role="alert">
              {error}
            </p>
          )}
        </form>
      )}
    </details>
  );
}
