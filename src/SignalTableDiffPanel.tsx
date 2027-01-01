import { useMemo, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import {
  AlertTriangle,
  ArrowLeftRight,
  Download,
  FileSpreadsheet,
  GitCompareArrows,
  Upload,
} from "lucide-react";
import { translate as tr } from "./language";
import type { Pma8tSignal } from "./pma8tSignals";
import type { PointTable } from "./pointTables";
import type { Project } from "./projectModel";
import type { Template } from "./types";
import {
  chooseHeader,
  columnLabels,
  excelColumnName,
  mapColumns,
} from "./pointImport";
import type { ColumnKey, PointImportReport, SheetPreview } from "./pointImport";
import {
  DIFF_FIELD_LABELS,
  diffReportWorkbook,
  diffSignalTables,
  importedSignalsToDiffSignals,
  inspectWorkbookInBrowser,
  parseWorkbookInBrowser,
  projectCatalogToDiffSignals,
} from "./signalTableDiff";
import type {
  DiffFieldKey,
  DiffSignal,
  SignalDiffRow,
} from "./signalTableDiff";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@/components/ui/select";
import "./features.css";

type UploadedWorkbookState = {
  fileName: string;
  rawBytes: number[];
  buffer: ArrayBuffer;
  sheets: SheetPreview[];
  sheet: string;
  headerRow: number;
  columns: Partial<Record<ColumnKey, number>>;
  signals: DiffSignal[];
  warnings: number;
};

type SourceMode = "project" | "excel";
type StatusFilter =
  | "changes"
  | "breaking"
  | "added"
  | "removed"
  | "modified"
  | "metadata"
  | "affected"
  | "unchanged"
  | "all";

const PAGE_SIZE = 50;
const MAX_EXCEL_BYTES = 16 * 1024 * 1024;

async function parseUploadedSheet(
  rawBytes: number[],
  buffer: ArrayBuffer,
  sheet: string,
  headerRow: number,
  columns: Partial<Record<ColumnKey, number>>,
): Promise<{ signals: DiffSignal[]; warnings: number }> {
  if (columns.id == null) throw new Error(tr("请映射信号 VID 列。"));
  if (isTauri()) {
    const report = await invoke<PointImportReport>("import_signal_workbook", {
      bytes: rawBytes,
      options: {
        sheet,
        headerRow,
        columns,
        baseOffset: 0,
        relativeOffsets: true,
        endian: "be",
        payloadLength: null,
        fallbackDefaults: true,
        projectFilter: "",
        packageFilter: "",
        fullTableMode: true,
      },
    });
    if (report.errorCount > 0 && !report.signals.length) {
      throw new Error(report.errors[0] || tr("Excel 全量表解析失败。"));
    }
    return {
      signals: importedSignalsToDiffSignals(
        report.signals,
        columns.offset != null,
      ),
      warnings: report.warningCount,
    };
  }
  return parseWorkbookInBrowser(buffer, { sheet, headerRow, columns });
}

function SourcePanel({
  roleLabel,
  mode,
  onModeChange,
  hasProjectTable,
  projectLabel,
  projectCount,
  uploaded,
  onUploadedChange,
  busy,
  setBusy,
  onError,
}: {
  roleLabel: string;
  mode: SourceMode;
  onModeChange: (mode: SourceMode) => void;
  hasProjectTable: boolean;
  projectLabel: string;
  projectCount: number;
  uploaded: UploadedWorkbookState | null;
  onUploadedChange: (state: UploadedWorkbookState | null) => void;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  onError: (msg: string) => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const currentSheet = uploaded?.sheets.find((s) => s.name === uploaded.sheet);
  const headers = Array.from(
    { length: currentSheet?.columns ?? 0 },
    (_, i) => currentSheet?.preview[(uploaded?.headerRow ?? 1) - 1]?.[i] ?? "",
  );
  const colLabel = (i: number) =>
    `${excelColumnName(i)} · ${headers[i] || tr("空表头")}`;

  async function handleFile(file: File) {
    onError("");
    if (file.size > MAX_EXCEL_BYTES) {
      onError(tr("Excel 文件不能超过 16 MiB。"));
      return;
    }
    setBusy(true);
    try {
      const buffer = await file.arrayBuffer();
      const rawBytes = Array.from(new Uint8Array(buffer));
      const sheets = isTauri()
        ? await invoke<SheetPreview[]>("inspect_signal_workbook", {
            bytes: rawBytes,
          })
        : await inspectWorkbookInBrowser(buffer);
      if (!sheets.length) throw new Error(tr("工作簿中没有工作表。"));
      const best = chooseHeader(sheets);
      const sheetObj = sheets.find((s) => s.name === best.sheet) ?? sheets[0];
      const cols = mapColumns(sheetObj.preview[best.row - 1] ?? []);
      const parsed = await parseUploadedSheet(
        rawBytes,
        buffer,
        sheetObj.name,
        best.row,
        cols,
      );
      onModeChange("excel");
      onUploadedChange({
        fileName: file.name,
        rawBytes,
        buffer,
        sheets,
        sheet: sheetObj.name,
        headerRow: best.row,
        columns: cols,
        signals: parsed.signals,
        warnings: parsed.warnings,
      });
    } catch (e) {
      onError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function reloadMapping(next: {
    sheet?: string;
    headerRow?: number;
    columns?: Partial<Record<ColumnKey, number>>;
  }) {
    if (!uploaded) return;
    onError("");
    setBusy(true);
    try {
      const sheet = next.sheet ?? uploaded.sheet;
      const sheetObj =
        uploaded.sheets.find((s) => s.name === sheet) ?? uploaded.sheets[0];
      const headerRow =
        next.headerRow ??
        (next.sheet ? chooseHeader([sheetObj]).row : uploaded.headerRow);
      const columns =
        next.columns ??
        (next.sheet || next.headerRow
          ? mapColumns(sheetObj.preview[headerRow - 1] ?? [])
          : uploaded.columns);
      const parsed = await parseUploadedSheet(
        uploaded.rawBytes,
        uploaded.buffer,
        sheet,
        headerRow,
        columns,
      );
      onUploadedChange({
        ...uploaded,
        sheet,
        headerRow,
        columns,
        signals: parsed.signals,
        warnings: parsed.warnings,
      });
    } catch (e) {
      onError(String(e));
    } finally {
      setBusy(false);
    }
  }

  const activeCount =
    mode === "project" ? projectCount : (uploaded?.signals.length ?? 0);

  return (
    <section className="panel diff-source-card" aria-label={roleLabel}>
      <div className="diff-source-header">
        <span className="diff-source-title">
          <FileSpreadsheet size={17} />
          {roleLabel}
        </span>
        <span className="diff-source-meta">
          {activeCount > 0
            ? `${activeCount.toLocaleString()} ${tr("个唯一 VID")}`
            : tr("尚未载入表数据")}
        </span>
      </div>

      <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
        <Select
          disabled={busy}
          value={mode}
          onValueChange={(val) => onModeChange(val as SourceMode)}
        >
          <SelectTrigger aria-label={`${roleLabel} ${tr("数据来源")}`}>
            {mode === "project"
              ? tr("当前项目全量表 / 点表")
              : tr("外部 Excel 全量表")}
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="project" disabled={!hasProjectTable}>
              {tr("当前项目全量表 / 点表")}
            </SelectItem>
            <SelectItem value="excel">{tr("外部 Excel 全量表")}</SelectItem>
          </SelectContent>
        </Select>
        <Button
          type="button"
          variant="outline"
          disabled={busy}
          onClick={() => fileRef.current?.click()}
        >
          <Upload size={14} />
          {uploaded && mode === "excel"
            ? tr("更换 Excel")
            : tr("上传 Excel 文件")}
        </Button>
      </div>

      <input
        hidden
        ref={fileRef}
        type="file"
        accept={isTauri() ? ".xlsx,.xls" : ".xlsx"}
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) void handleFile(f);
        }}
      />

      {mode === "project" ? (
        <p className="help-text">
          {hasProjectTable
            ? `${projectLabel} · ${projectCount.toLocaleString()} ${tr("个信号")}`
            : tr("当前项目尚未导入全量信号表，请上传 Excel 文件进行对比。")}
        </p>
      ) : uploaded ? (
        <>
          <p className="help-text">
            <strong>{uploaded.fileName}</strong> · {uploaded.sheet} ·{" "}
            {uploaded.signals.length.toLocaleString()} {tr("个唯一 VID")}
            {uploaded.warnings > 0
              ? `（${tr("跳过重复 VID")} ${uploaded.warnings} ${tr("行")}）`
              : ""}
          </p>
          <details className="diff-mapping-details">
            <summary>{tr("调整工作表、表头行或列映射")}</summary>
            <div className="diff-mapping-grid">
              <label>
                {tr("工作表（Sheet）")}
                <Select
                  disabled={busy}
                  value={uploaded.sheet}
                  onValueChange={(sheet) => void reloadMapping({ sheet })}
                >
                  <SelectTrigger className="w-full">
                    {uploaded.sheet}
                  </SelectTrigger>
                  <SelectContent>
                    {uploaded.sheets.map((s) => (
                      <SelectItem key={s.name} value={s.name}>
                        {s.name} · {s.rows} {tr("行")}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </label>
              <label>
                {tr("表头行（从1开始）")}
                <Input
                  type="number"
                  min={1}
                  max={Math.max(1, Math.min(30, (currentSheet?.rows ?? 2) - 1))}
                  disabled={busy}
                  value={uploaded.headerRow}
                  onChange={(e) =>
                    void reloadMapping({
                      headerRow: Math.max(1, Number(e.target.value) || 1),
                    })
                  }
                />
              </label>
              {(Object.keys(columnLabels) as ColumnKey[]).map((key) => (
                <label key={key}>
                  {tr(columnLabels[key])}
                  <Select
                    disabled={busy}
                    value={
                      uploaded.columns[key] != null
                        ? String(uploaded.columns[key])
                        : "unmapped"
                    }
                    onValueChange={(val) => {
                      const nextCols = { ...uploaded.columns };
                      if (val === "unmapped") delete nextCols[key];
                      else nextCols[key] = Number(val);
                      void reloadMapping({ columns: nextCols });
                    }}
                  >
                    <SelectTrigger className="w-full">
                      {uploaded.columns[key] != null
                        ? colLabel(uploaded.columns[key]!)
                        : tr("未映射")}
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="unmapped">{tr("未映射")}</SelectItem>
                      {headers.map((_, idx) => (
                        <SelectItem key={idx} value={String(idx)}>
                          {colLabel(idx)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </label>
              ))}
            </div>
          </details>
        </>
      ) : (
        <p className="help-text">
          {tr(
            "支持导入 .xlsx / .xls 全量表，自动识别表头与 VID、偏移、类型、默认值列。",
          )}
        </p>
      )}
    </section>
  );
}

function renderDelta(
  row: SignalDiffRow,
  field: DiffFieldKey,
  formatVal?: (s?: DiffSignal) => string,
) {
  const beforeText = formatVal
    ? formatVal(row.before)
    : String(row.before?.[field] ?? "—");
  const afterText = formatVal
    ? formatVal(row.after)
    : String(row.after?.[field] ?? "—");
  if (row.status === "added")
    return <span className="mono">{afterText || "—"}</span>;
  if (row.status === "removed")
    return <span className="mono">{beforeText || "—"}</span>;
  const changed = row.changes.some((c) => c.field === field);
  if (!changed && beforeText === afterText) {
    return <span className="mono">{afterText || "—"}</span>;
  }
  return (
    <span className="diff-delta">
      <span className="diff-old">{beforeText || "（空）"}</span>
      <span aria-hidden="true">→</span>
      <span className="diff-new">{afterText || "（空）"}</span>
    </span>
  );
}

export default function SignalTableDiff({
  project,
  template,
  projectSignals,
  projectTable,
}: {
  project?: Project;
  template?: Template;
  projectSignals: Pma8tSignal[];
  projectTable?: PointTable;
}) {
  const hasProjectTable = projectSignals.length > 0;
  const projectLabel = useMemo(() => {
    if (template?.signalTable) {
      return `${template.signalTable.sourceFile} · ${template.signalTable.sheet}`;
    }
    if (template?.profile === "pma8t-v08") return template.name;
    return project?.name ?? tr("当前项目点表");
  }, [template, project]);

  const projectDiffSignals = useMemo(
    () =>
      hasProjectTable
        ? projectCatalogToDiffSignals(projectSignals, template, projectTable)
        : [],
    [hasProjectTable, projectSignals, template, projectTable],
  );

  const [baseMode, setBaseMode] = useState<SourceMode>(
    hasProjectTable ? "project" : "excel",
  );
  const [targetMode, setTargetMode] = useState<SourceMode>("excel");
  const [baseUploaded, setBaseUploaded] =
    useState<UploadedWorkbookState | null>(null);
  const [targetUploaded, setTargetUploaded] =
    useState<UploadedWorkbookState | null>(null);
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const [statusFilter, setStatusFilter] = useState<StatusFilter>("changes");
  const [fieldFilter, setFieldFilter] = useState<string>("all");
  const [systemFilter, setSystemFilter] = useState<string>("all");
  const [packageFilter, setPackageFilter] = useState<string>("all");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);

  const baseSignals =
    baseMode === "project" ? projectDiffSignals : (baseUploaded?.signals ?? []);
  const targetSignals =
    targetMode === "project"
      ? projectDiffSignals
      : (targetUploaded?.signals ?? []);

  const baseLabel =
    baseMode === "project"
      ? `${tr("当前项目")}（${projectLabel}）`
      : baseUploaded
        ? `${baseUploaded.fileName} · ${baseUploaded.sheet}`
        : tr("未选择基准表");
  const targetLabel =
    targetMode === "project"
      ? `${tr("当前项目")}（${projectLabel}）`
      : targetUploaded
        ? `${targetUploaded.fileName} · ${targetUploaded.sheet}`
        : tr("未选择目标表");

  const diffResult = useMemo(() => {
    if (!baseSignals.length || !targetSignals.length) return null;
    return diffSignalTables({
      baseLabel,
      targetLabel,
      base: baseSignals,
      target: targetSignals,
      cases: project?.cases ?? [],
      projectSignals,
    });
  }, [
    baseLabel,
    targetLabel,
    baseSignals,
    targetSignals,
    project?.cases,
    projectSignals,
  ]);

  const systems = useMemo(() => {
    if (!diffResult) return [];
    const set = new Set<string>();
    for (const r of diffResult.rows) {
      if (r.before?.system) set.add(r.before.system);
      if (r.after?.system) set.add(r.after.system);
    }
    return [...set].sort();
  }, [diffResult]);

  const packages = useMemo(() => {
    if (!diffResult) return [];
    const set = new Set<string>();
    for (const r of diffResult.rows) {
      if (r.before?.packageId) set.add(r.before.packageId);
      if (r.after?.packageId) set.add(r.after.packageId);
    }
    return [...set].sort((a, b) =>
      a.localeCompare(b, undefined, { numeric: true }),
    );
  }, [diffResult]);

  const filteredRows = useMemo(() => {
    if (!diffResult) return [];
    const q = query.trim().toLowerCase();
    return diffResult.rows.filter((r) => {
      if (statusFilter === "changes" && r.status === "unchanged") return false;
      if (
        statusFilter === "breaking" &&
        !(r.status === "removed" || (r.status === "modified" && r.breaking))
      )
        return false;
      if (statusFilter === "added" && r.status !== "added") return false;
      if (statusFilter === "removed" && r.status !== "removed") return false;
      if (statusFilter === "modified" && r.status !== "modified") return false;
      if (
        statusFilter === "metadata" &&
        !(r.status === "modified" && !r.breaking)
      )
        return false;
      if (
        statusFilter === "affected" &&
        !(r.status !== "unchanged" && r.affectedCases.length > 0)
      )
        return false;
      if (statusFilter === "unchanged" && r.status !== "unchanged")
        return false;

      if (
        fieldFilter !== "all" &&
        !r.changes.some((c) => c.field === fieldFilter)
      )
        return false;

      if (
        systemFilter !== "all" &&
        r.before?.system !== systemFilter &&
        r.after?.system !== systemFilter
      )
        return false;

      if (
        packageFilter !== "all" &&
        r.before?.packageId !== packageFilter &&
        r.after?.packageId !== packageFilter
      )
        return false;

      if (q) {
        const hay = [
          r.vid,
          r.before?.name,
          r.after?.name,
          r.before?.description,
          r.after?.description,
          r.affectedCases.join(" "),
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [
    diffResult,
    statusFilter,
    fieldFilter,
    systemFilter,
    packageFilter,
    query,
  ]);

  const totalPages = Math.max(1, Math.ceil(filteredRows.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages - 1);
  const pageRows = filteredRows.slice(
    safePage * PAGE_SIZE,
    (safePage + 1) * PAGE_SIZE,
  );

  function swapSources() {
    setBaseMode(targetMode);
    setTargetMode(baseMode);
    setBaseUploaded(targetUploaded);
    setTargetUploaded(baseUploaded);
    setPage(0);
  }

  async function handleExport() {
    if (!diffResult || exporting) return;
    setExporting(true);
    setError("");
    setNotice("");
    try {
      const bytes = await diffReportWorkbook(diffResult);
      const fileName = `sendp-table-diff-${new Date().toISOString().slice(0, 10)}.xlsx`;
      if (isTauri()) {
        const saved = await invoke<string | null>("export_xlsx", {
          name: fileName,
          bytes: Array.from(bytes),
        });
        if (saved) setNotice(`${tr("已导出对比报告：")}${saved}`);
      } else {
        const url = URL.createObjectURL(
          new Blob([bytes], {
            type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          }),
        );
        const a = document.createElement("a");
        a.href = url;
        a.download = fileName;
        a.click();
        URL.revokeObjectURL(url);
        setNotice(`${tr("已导出对比报告：")}${fileName}`);
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className="feature-page signal-table-diff">
      {error && (
        <div className="console-error" role="alert">
          {error}
          <Button variant="ghost" size="sm" onClick={() => setError("")}>
            {tr("关闭")}
          </Button>
        </div>
      )}
      {notice && (
        <div className="notice" role="status">
          {notice}
          <Button variant="ghost" size="sm" onClick={() => setNotice("")}>
            {tr("关闭")}
          </Button>
        </div>
      )}

      <div
        className="row"
        style={{ justifyContent: "space-between", flexWrap: "wrap" }}
      >
        <span className="help-text">
          {tr(
            "按 VID 对比两份全量表的包 ID、数据类型、字节/位偏移、默认值及描述变更，并自动检测对当前项目发送用例的影响。",
          )}
        </span>
        <div className="row">
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={swapSources}
          >
            <ArrowLeftRight size={14} />
            {tr("交换基准与目标表")}
          </Button>
          <Button
            type="button"
            disabled={!diffResult || exporting}
            onClick={() => void handleExport()}
          >
            <Download size={14} />
            {exporting ? tr("导出中…") : tr("导出 Excel 对比报告")}
          </Button>
        </div>
      </div>

      <div className="feature-sources-grid">
        <SourcePanel
          roleLabel={tr("基准表（旧版 A）")}
          mode={baseMode}
          onModeChange={(m) => {
            setBaseMode(m);
            setPage(0);
          }}
          hasProjectTable={hasProjectTable}
          projectLabel={projectLabel}
          projectCount={projectDiffSignals.length}
          uploaded={baseUploaded}
          onUploadedChange={(u) => {
            setBaseUploaded(u);
            setPage(0);
          }}
          busy={busy}
          setBusy={setBusy}
          onError={setError}
        />
        <SourcePanel
          roleLabel={tr("目标表（新版 B）")}
          mode={targetMode}
          onModeChange={(m) => {
            setTargetMode(m);
            setPage(0);
          }}
          hasProjectTable={hasProjectTable}
          projectLabel={projectLabel}
          projectCount={projectDiffSignals.length}
          uploaded={targetUploaded}
          onUploadedChange={(u) => {
            setTargetUploaded(u);
            setPage(0);
          }}
          busy={busy}
          setBusy={setBusy}
          onError={setError}
        />
      </div>

      {!diffResult ? (
        <section className="panel feature-section">
          <div className="console-empty">
            <GitCompareArrows size={28} />
            <p>
              {tr(
                "请为基准表（旧版 A）和目标表（新版 B）选择当前项目点表或上传 Excel 全量表，加载完成后自动生成对比结果。",
              )}
            </p>
          </div>
        </section>
      ) : (
        <section className="panel feature-section">
          <div className="panel-heading">
            <div>
              <h2>{tr("版本对比结果")}</h2>
              <span className="subtle">
                {diffResult.baseCount.toLocaleString()} →{" "}
                {diffResult.targetCount.toLocaleString()} VID
              </span>
            </div>
          </div>

          <div
            className="diff-summary-strip"
            role="group"
            aria-label={tr("变更类型筛选")}
          >
            {(
              [
                [
                  "changes",
                  tr("全部变更"),
                  diffResult.addedCount +
                    diffResult.removedCount +
                    diffResult.modifiedCount,
                ],
                [
                  "breaking",
                  tr("关键协议变更 / 删除"),
                  diffResult.removedCount + diffResult.breakingModifiedCount,
                ],
                ["added", tr("新增信号"), diffResult.addedCount],
                ["removed", tr("删除信号"), diffResult.removedCount],
                ["modified", tr("已修改"), diffResult.modifiedCount],
                ["metadata", tr("仅描述变更"), diffResult.metadataOnlyCount],
                [
                  "affected",
                  tr("影响当前用例"),
                  diffResult.rows.filter(
                    (r) =>
                      r.status !== "unchanged" && r.affectedCases.length > 0,
                  ).length,
                ],
                ["unchanged", tr("未变化"), diffResult.unchangedCount],
                ["all", tr("全部 VID"), diffResult.rows.length],
              ] as const
            ).map(([key, label, count]) => (
              <button
                key={key}
                type="button"
                className={`diff-filter-chip ${statusFilter === key ? "is-active" : ""}`}
                aria-pressed={statusFilter === key}
                onClick={() => {
                  setStatusFilter(key);
                  setPage(0);
                }}
              >
                <span>{label}</span>
                <b>{count.toLocaleString()}</b>
              </button>
            ))}
          </div>

          {diffResult.affectedCases.length > 0 && (
            <div className="diff-impact-box" role="status">
              <div className="row" style={{ gap: 8 }}>
                <AlertTriangle size={16} />
                <strong>
                  {tr("检测到当前项目有")} {diffResult.affectedCases.length}{" "}
                  {tr("个发送用例引用了已删除或发生变更的信号")}
                </strong>
              </div>
              <ul className="diff-impact-list">
                {diffResult.affectedCases.slice(0, 10).map((item) => (
                  <li key={item.caseId}>
                    <strong>{item.caseName}</strong>
                    {item.removedVids.length > 0 &&
                      ` · ${tr("已删除 VID")} (${item.removedVids.length}): ${item.removedVids.slice(0, 6).join(", ")}${item.removedVids.length > 6 ? "…" : ""}`}
                    {item.breakingVids.length > 0 &&
                      ` · ${tr("协议关键变更 VID")} (${item.breakingVids.length}): ${item.breakingVids.slice(0, 6).join(", ")}${item.breakingVids.length > 6 ? "…" : ""}`}
                    {item.metadataVids.length > 0 &&
                      ` · ${tr("描述变更 VID")} (${item.metadataVids.length})`}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="diff-filters-bar">
            <Input
              aria-label={tr("搜索对比信号")}
              placeholder={tr("搜索 VID、信号名称、描述或受影响用例")}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setPage(0);
              }}
            />
            <Select
              value={fieldFilter}
              onValueChange={(v) => {
                setFieldFilter(v);
                setPage(0);
              }}
            >
              <SelectTrigger aria-label={tr("按变更字段筛选")}>
                {fieldFilter === "all"
                  ? tr("全部变更字段")
                  : tr(DIFF_FIELD_LABELS[fieldFilter as DiffFieldKey])}
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{tr("全部变更字段")}</SelectItem>
                {(Object.keys(DIFF_FIELD_LABELS) as DiffFieldKey[]).map((k) => (
                  <SelectItem key={k} value={k}>
                    {tr(DIFF_FIELD_LABELS[k])}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select
              value={packageFilter}
              onValueChange={(v) => {
                setPackageFilter(v);
                setPage(0);
              }}
            >
              <SelectTrigger aria-label={tr("按包 ID 筛选")}>
                {packageFilter === "all"
                  ? tr("全部包 ID")
                  : `${tr("包 ID")} ${packageFilter}`}
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{tr("全部包 ID")}</SelectItem>
                {packages.map((pkg) => (
                  <SelectItem key={pkg} value={pkg}>
                    {tr("包 ID")} {pkg}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select
              value={systemFilter}
              onValueChange={(v) => {
                setSystemFilter(v);
                setPage(0);
              }}
            >
              <SelectTrigger aria-label={tr("按子系统筛选")}>
                {systemFilter === "all" ? tr("全部子系统") : systemFilter}
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{tr("全部子系统")}</SelectItem>
                {systems.map((sys) => (
                  <SelectItem key={sys} value={sys}>
                    {sys}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="feature-table-wrap">
            <table className="feature-table">
              <thead>
                <tr>
                  <th>{tr("变更类型")}</th>
                  <th>VID</th>
                  <th>{tr("信号名称 / 子系统")}</th>
                  <th>{tr("包 ID")}</th>
                  <th>{tr("数据类型")}</th>
                  <th>{tr("字节 / 位偏移")}</th>
                  <th>{tr("默认值")}</th>
                  <th>{tr("变更字段与用例影响")}</th>
                </tr>
              </thead>
              <tbody>
                {pageRows.map((row) => {
                  const sig = row.after ?? row.before!;
                  const offsetChanged = row.changes.some(
                    (c) => c.field === "offset" || c.field === "bit",
                  );
                  return (
                    <tr key={row.vid}>
                      <td>
                        <span
                          className={`diff-status-tag ${
                            row.status === "added"
                              ? "is-added"
                              : row.status === "removed"
                                ? "is-removed"
                                : row.status === "modified"
                                  ? row.breaking
                                    ? "is-breaking"
                                    : "is-modified"
                                  : ""
                          }`}
                        >
                          {row.status === "added"
                            ? tr("新增")
                            : row.status === "removed"
                              ? tr("已删除")
                              : row.status === "modified"
                                ? row.breaking
                                  ? tr("协议变更")
                                  : tr("描述变更")
                                : tr("未变化")}
                        </span>
                      </td>
                      <td className="mono">{row.vid}</td>
                      <td>
                        {renderDelta(row, "name")}
                        <small>{sig.system || "—"}</small>
                      </td>
                      <td>{renderDelta(row, "packageId")}</td>
                      <td>{renderDelta(row, "kind")}</td>
                      <td>
                        {offsetChanged && row.before && row.after ? (
                          <span className="diff-delta">
                            <span className="diff-old">
                              {row.before.offset}/{row.before.bit}
                            </span>
                            <span aria-hidden="true">→</span>
                            <span className="diff-new">
                              {row.after.offset}/{row.after.bit}
                            </span>
                          </span>
                        ) : (
                          <span className="mono">
                            {sig.offset} / {sig.bit}
                          </span>
                        )}
                      </td>
                      <td>{renderDelta(row, "defaultValue")}</td>
                      <td>
                        {row.changes.map((c) => (
                          <span
                            key={c.field}
                            className={`diff-field-pill ${c.breaking ? "is-breaking" : ""}`}
                          >
                            {tr(DIFF_FIELD_LABELS[c.field])}
                          </span>
                        ))}
                        {row.affectedCases.length > 0 && (
                          <small>
                            {tr("影响用例：")}
                            {row.affectedCases.join("、")}
                          </small>
                        )}
                        {!row.changes.length &&
                          !row.affectedCases.length &&
                          (sig.description ? (
                            <small>{sig.description}</small>
                          ) : (
                            "—"
                          ))}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {!pageRows.length && (
            <div className="console-empty">
              {tr("当前筛选条件下没有匹配的信号记录。")}
            </div>
          )}

          <div className="console-pager">
            <span>
              {tr("共")} {filteredRows.length.toLocaleString()} {tr("条")} ·{" "}
              {tr("第")} {safePage + 1} / {totalPages} {tr("页")}
            </span>
            <Button
              variant="outline"
              size="sm"
              disabled={safePage === 0}
              onClick={() => setPage((p) => Math.max(0, p - 1))}
            >
              {tr("上一页")}
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={safePage >= totalPages - 1}
              onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
            >
              {tr("下一页")}
            </Button>
          </div>
        </section>
      )}
    </div>
  );
}
