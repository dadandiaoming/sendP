import { translate as tr } from "./language";
import SignalBitOffsetWarnings from "./SignalBitOffsetWarnings";
import { useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { FileSpreadsheet, Upload } from "lucide-react";
import type { Template } from "./types";
import type { Project, CaseSignal } from "./projectModel";
import type { PointTable } from "./pointTables";
import SignalImportConflicts from "./SignalImportConflicts";
import {
  chooseHeader,
  columnLabels,
  mapColumns,
  migratePointCases,
  requiredColumns,
  excelColumnName,
} from "./pointImport";
import type { ColumnKey, SheetPreview, PointImportReport } from "./pointImport";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@/components/ui/select";
export default function SignalTableImport({
  template,
  project,
  definitions,
  locked,
  defaultFullTable = false,
  onApply,
}: {
  template: Template;
  project: Project;
  definitions: CaseSignal[];
  locked: boolean;
  defaultFullTable?: boolean;
  onApply: (table: PointTable) => Promise<void>;
}) {
  const input = useRef<HTMLInputElement>(null),
    bytes = useRef<number[]>([]);
  const [file, setFile] = useState(""),
    [sheets, setSheets] = useState<SheetPreview[]>([]),
    [sheet, setSheet] = useState(""),
    [header, setHeader] = useState(1),
    [columns, setColumns] = useState<Partial<Record<ColumnKey, number>>>({});
  const [base, setBase] = useState(
      template.signalTable?.baseOffset ?? (template.mode === "excel" ? 0 : 35),
    ),
    [relative, setRelative] = useState(template.mode === "excel"),
    [endian, setEndian] = useState<"be" | "le">(
      template.signalTable?.endian ?? "be",
    ),
    [length, setLength] = useState(
      String(
        template.signalTable?.payloadLength ??
          (template.profile === "pma8t-v08" ? 13904 : ""),
      ),
    ),
    [projectFilter, setProjectFilter] = useState(""),
    [packageFilter, setPackageFilter] = useState(""),
    [fullTableMode, setFullTableMode] = useState(
      template.signalTable?.fullTable ?? defaultFullTable,
    );
  const [fieldId, setFieldId] = useState(
    template.signalTable?.fieldId ??
      (template.fields.some((f) => f.id === "payload" && f.kind === "hex")
        ? "payload"
        : ""),
  );
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [report, setReport] = useState<PointImportReport | null>(null),
    [applied, setApplied] = useState(false);
  const current = sheets.find((s) => s.name === sheet),
    headers = Array.from(
      { length: current?.columns ?? 0 },
      (_, i) => current?.preview[header - 1]?.[i] ?? "",
    );
  const activeRequiredColumns: ColumnKey[] = fullTableMode
    ? ["id"]
    : requiredColumns;
  const missingColumns = activeRequiredColumns.filter(
    (key) => columns[key] == null,
  );
  const validHeader =
    Number.isInteger(header) &&
    header >= 1 &&
    header <= Math.min(30, (current?.rows ?? 0) - 1);
  const sourceLabel = (index: number) =>
    `${excelColumnName(index)} · ${headers[index] || "空表头"}`;
  const invalidate = () => {
    setReport(null);
    setApplied(false);
    setError("");
  };
  async function choose(file: File) {
    invalidate();
    setBusy(true);
    setSheets([]);
    setFile("");
    bytes.current = [];
    try {
      if (file.size > 16 * 1024 * 1024)
        throw new Error("Excel 文件不能超过16 MiB。");
      bytes.current = Array.from(new Uint8Array(await file.arrayBuffer()));
      const result = await invoke<SheetPreview[]>("inspect_signal_workbook", {
        bytes: bytes.current,
      });
      if (!result.length) throw new Error("工作簿中没有工作表。");
      const best = chooseHeader(result);
      setSheets(result);
      setSheet(best.sheet);
      setHeader(best.row);
      setColumns(
        mapColumns(
          result.find((s) => s.name === best.sheet)!.preview[best.row - 1] ??
            [],
        ),
      );
      setFile(file.name);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  async function inspect() {
    setBusy(true);
    setError("");
    setReport(null);
    setApplied(false);
    try {
      if (projectFilter && !Object.hasOwn(columns, "project"))
        throw new Error("请先映射项目号列。");
      if (packageFilter && !Object.hasOwn(columns, "package"))
        throw new Error("请先映射包 ID 列。");
      setReport(
        await invoke<PointImportReport>("import_signal_workbook", {
          bytes: bytes.current,
          options: {
            sheet,
            headerRow: header,
            columns,
            baseOffset: base,
            relativeOffsets: relative,
            endian,
            payloadLength: length === "" ? null : Number(length),
            fallbackDefaults: true,
            projectFilter,
            packageFilter,
            fullTableMode,
          },
        }),
      );
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  const detectedProjectCode =
    report?.signals.find((s) => s.projectCode?.trim())?.projectCode?.trim() ||
    undefined;
  const table: PointTable | null = report
    ? {
        source: {
          id: "preview",
          name: file.replace(/\.[^.]+$/, "") + " · " + sheet,
          fieldId: fieldId || "new-payload",
          baseOffset: base,
          endian,
          payloadLength: report.payloadLength,
          signalCount: report.signals.length,
          sourceFile: file,
          sheet,
          ...(fullTableMode ? { fullTable: true } : {}),
          ...(detectedProjectCode ? { projectCode: detectedProjectCode } : {}),
        },
        signals: report.signals,
        defaultPayloadHex: report.defaultPayloadHex,
      }
    : null;
  const migration = table
    ? migratePointCases(project.cases, definitions, table)
    : null;
  return (
    <section className="panel point-import">
      <div className="point-import-heading">
        <div>
          <FileSpreadsheet size={20} />
          <div>
            <h2>{tr("项目 Excel 点表")}</h2>
            <p>
              {template.signalTable
                ? `${template.signalTable.sourceFile} · ${template.signalTable.sheet} · ${template.signalTable.signalCount} 个信号${template.signalTable.fullTable ? tr("（多包全量表 · Kafka JSON）") : ""}`
                : tr(
                    "请先上传 Excel 信号表，再选择 Sheet 并映射列。支持单包字节组包与多包全量表 Kafka JSON 发送。",
                  )}
            </p>
            <label className="col-span-full">
              {tr("导入用途")}
              <Select
                disabled={busy || locked}
                value={fullTableMode ? "full" : "binary"}
                onValueChange={(value) => {
                  setFullTableMode(value === "full");
                  invalidate();
                }}
              >
                <SelectTrigger
                  aria-label={tr("点表导入用途")}
                  className="w-full"
                >
                  {fullTableMode
                    ? tr(
                        "多包全量信号表（Kafka JSON 直发，保留全部包 VID 与默认值）",
                      )
                    : tr(
                        "单包二进制载荷（TCP / UDP 组包，校验单包字节与位偏移）",
                      )}
                </SelectTrigger>
                <SelectContent position="popper" align="start">
                  <SelectItem value="binary">
                    {tr(
                      "单包二进制载荷（TCP / UDP 组包，校验单包字节与位偏移）",
                    )}
                  </SelectItem>
                  <SelectItem value="full">
                    {tr(
                      "多包全量信号表（Kafka JSON 直发，保留全部包 VID 与默认值）",
                    )}
                  </SelectItem>
                </SelectContent>
              </Select>
            </label>
          </div>
        </div>
        <Button
          variant="outline"
          onClick={() => input.current?.click()}
          disabled={!isTauri() || busy || locked}
        >
          <Upload size={14} />
          {busy ? tr("处理中…") : tr("导入 / 更换 Excel")}
        </Button>
      </div>
      <input
        hidden
        ref={input}
        type="file"
        accept=".xlsx,.xls"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) void choose(f);
        }}
      />
      {!isTauri() && (
        <p className="help-text">
          {tr("请在桌面应用中导入 .xlsx / .xls（最大16 MiB）。")}
        </p>
      )}
      {locked && (
        <p className="help-text">
          {tr("请先停止当前项目任务并关闭连接，再更换点表。")}
        </p>
      )}
      {!!sheets.length && (
        <fieldset
          disabled={busy || locked}
          className="point-import-form"
          onChange={invalidate}
        >
          <legend>{tr("1. 选择 Sheet 与表头")}</legend>
          <p className="help-text">
            {file}{" "}
            {tr("· 只导入所选 Sheet 的数据，切换 Sheet 后会重新识别列映射。")}
          </p>
          <div className="point-import-grid">
            <label>
              {tr("工作表（Sheet）")}
              <Select
                disabled={busy || locked}
                value={sheet}
                onValueChange={(value) => {
                  setSheet(value);
                  invalidate();
                  const chosen = sheets.find((s) => s.name === value)!;
                  const best = chooseHeader([chosen]);
                  setHeader(best.row);
                  setColumns(mapColumns(chosen.preview[best.row - 1] ?? []));
                }}
              >
                <SelectTrigger aria-label={tr("点表工作表")} className="w-full">
                  {sheet}
                </SelectTrigger>
                <SelectContent position="popper" align="start">
                  {sheets.map((s) => (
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
                max={Math.max(1, Math.min(30, (current?.rows ?? 0) - 1))}
                value={header}
                onChange={(e) => {
                  setHeader(Number(e.target.value));
                  setColumns(
                    mapColumns(
                      current?.preview[Number(e.target.value) - 1] ?? [],
                    ),
                  );
                  invalidate();
                }}
              />
            </label>
            <label className="col-span-full">
              {tr("导入用途")}
              <Select
                disabled={busy || locked}
                value={fullTableMode ? "full" : "binary"}
                onValueChange={(value) => {
                  setFullTableMode(value === "full");
                  invalidate();
                }}
              >
                <SelectTrigger
                  aria-label={tr("点表导入用途")}
                  className="w-full"
                >
                  {fullTableMode
                    ? tr(
                        "多包全量信号表（Kafka JSON 直发，保留全部包 VID 与默认值）",
                      )
                    : tr(
                        "单包二进制载荷（TCP / UDP 组包，校验单包字节与位偏移）",
                      )}
                </SelectTrigger>
                <SelectContent position="popper" align="start">
                  <SelectItem value="binary">
                    {tr(
                      "单包二进制载荷（TCP / UDP 组包，校验单包字节与位偏移）",
                    )}
                  </SelectItem>
                  <SelectItem value="full">
                    {tr(
                      "多包全量信号表（Kafka JSON 直发，保留全部包 VID 与默认值）",
                    )}
                  </SelectItem>
                </SelectContent>
              </Select>
            </label>
          </div>
          {!validHeader && (
            <p className="console-error" role="alert">
              {tr("请选择前 30 行内有效的表头行，表头下方须有数据。")}
            </p>
          )}
          {validHeader && (
            <div
              className="point-preview point-source-preview"
              tabIndex={0}
              aria-label={tr("所选 Sheet 数据预览，可滚动")}
            >
              <table>
                <caption>
                  {tr("源数据预览 ·")} {sheet} · {current?.rows} {tr("行 /")}{" "}
                  {current?.columns} {tr("列（显示表头及后 5 行）")}
                </caption>
                <thead>
                  <tr>
                    <th scope="col">{tr("Excel 行号")}</th>
                    {headers.map((_, i) => (
                      <th scope="col" key={i}>
                        {sourceLabel(i)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {current?.preview.slice(header, header + 5).map((row, i) => (
                    <tr key={i}>
                      <th scope="row">{header + i + 1}</th>
                      {headers.map((_, c) => (
                        <td key={c}>{row[c] || "—"}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
              <label className="col-span-full">
                {tr("导入用途")}
                <Select
                  disabled={busy || locked}
                  value={fullTableMode ? "full" : "binary"}
                  onValueChange={(value) => {
                    setFullTableMode(value === "full");
                    invalidate();
                  }}
                >
                  <SelectTrigger
                    aria-label={tr("点表导入用途")}
                    className="w-full"
                  >
                    {fullTableMode
                      ? tr(
                          "多包全量信号表（Kafka JSON 直发，保留全部包 VID 与默认值）",
                        )
                      : tr(
                          "单包二进制载荷（TCP / UDP 组包，校验单包字节与位偏移）",
                        )}
                  </SelectTrigger>
                  <SelectContent position="popper" align="start">
                    <SelectItem value="binary">
                      {tr(
                        "单包二进制载荷（TCP / UDP 组包，校验单包字节与位偏移）",
                      )}
                    </SelectItem>
                    <SelectItem value="full">
                      {tr(
                        "多包全量信号表（Kafka JSON 直发，保留全部包 VID 与默认值）",
                      )}
                    </SelectItem>
                  </SelectContent>
                </Select>
              </label>
            </div>
          )}
          <details open>
            <summary>{tr("2. 映射 Excel 列到信号字段（* 必填）")}</summary>
            <p className="help-text">
              {fullTableMode
                ? tr(
                    "已按表头自动匹配。全量表模式仅需映射信号 VID，建议同时映射默认值、项目号、包 ID、信号名称、数据类型和子系统。",
                  )
                : tr(
                    "已按表头自动匹配，可逐项修改。包 ID 必须映射；位偏移未映射或为空时按 0 校验。",
                  )}
            </p>
            <div className="point-preview point-column-mapping">
              <table>
                <thead>
                  <tr>
                    <th scope="col">{tr("目标信号字段")}</th>
                    <th scope="col">{tr("Excel 来源列")}</th>
                    <th scope="col">{tr("来源数据示例（前 3 行）")}</th>
                  </tr>
                </thead>
                <tbody>
                  {(Object.keys(columnLabels) as ColumnKey[]).map((key) => (
                    <tr key={key}>
                      <th scope="row">{tr(columnLabels[key])}</th>
                      <td>
                        <Select
                          disabled={busy || locked || !validHeader}
                          value={
                            columns[key] != null
                              ? String(columns[key])
                              : "unmapped"
                          }
                          onValueChange={(value) => {
                            setColumns((old) => {
                              const next = { ...old };
                              if (value === "unmapped") delete next[key];
                              else next[key] = Number(value);
                              return next;
                            });
                            invalidate();
                          }}
                        >
                          <SelectTrigger
                            className="w-full"
                            aria-label={`映射${tr(columnLabels[key])}`}
                            aria-invalid={
                              activeRequiredColumns.includes(key) &&
                              columns[key] == null
                            }
                          >
                            <span>
                              {columns[key] != null
                                ? sourceLabel(columns[key]!)
                                : tr("未映射")}
                            </span>
                          </SelectTrigger>
                          <SelectContent position="popper" align="start">
                            <SelectItem value="unmapped">
                              {tr("未映射")}
                            </SelectItem>
                            {headers.map((_, i) => (
                              <SelectItem key={i} value={String(i)}>
                                {sourceLabel(i)}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </td>
                      <td>
                        {columns[key] != null
                          ? current?.preview
                              .slice(header, header + 3)
                              .map((row) => row[columns[key]!] || "（空）")
                              .join(" / ") || "暂无预览数据"
                          : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <label className="col-span-full">
                {tr("导入用途")}
                <Select
                  disabled={busy || locked}
                  value={fullTableMode ? "full" : "binary"}
                  onValueChange={(value) => {
                    setFullTableMode(value === "full");
                    invalidate();
                  }}
                >
                  <SelectTrigger
                    aria-label={tr("点表导入用途")}
                    className="w-full"
                  >
                    {fullTableMode
                      ? tr(
                          "多包全量信号表（Kafka JSON 直发，保留全部包 VID 与默认值）",
                        )
                      : tr(
                          "单包二进制载荷（TCP / UDP 组包，校验单包字节与位偏移）",
                        )}
                  </SelectTrigger>
                  <SelectContent position="popper" align="start">
                    <SelectItem value="binary">
                      {tr(
                        "单包二进制载荷（TCP / UDP 组包，校验单包字节与位偏移）",
                      )}
                    </SelectItem>
                    <SelectItem value="full">
                      {tr(
                        "多包全量信号表（Kafka JSON 直发，保留全部包 VID 与默认值）",
                      )}
                    </SelectItem>
                  </SelectContent>
                </Select>
              </label>
            </div>
            {!!missingColumns.length && (
              <p className="console-error">
                {tr("请映射必填列：")}
                {missingColumns
                  .map((key) => tr(columnLabels[key]).replace(" *", ""))
                  .join("、")}
              </p>
            )}
          </details>
          <details>
            <summary>{tr("3. 编码、筛选与载荷设置")}</summary>
            <div className="point-import-grid">
              <label>
                {tr("偏移含义")}
                <Select
                  disabled={busy || locked}
                  value={relative ? "relative" : "absolute"}
                  onValueChange={(value) => {
                    setRelative(value === "relative");
                    invalidate();
                  }}
                >
                  <SelectTrigger className="w-full">
                    {relative
                      ? tr("载荷内相对偏移（从0开始）")
                      : tr("整帧绝对偏移（从0开始）")}
                  </SelectTrigger>
                  <SelectContent position="popper" align="start">
                    <SelectItem value="absolute">
                      {tr("整帧绝对偏移（从0开始）")}
                    </SelectItem>
                    <SelectItem value="relative">
                      {tr("载荷内相对偏移（从0开始）")}
                    </SelectItem>
                  </SelectContent>
                </Select>
              </label>
              <label>
                {tr("载荷起始偏移")}
                <Input
                  type="number"
                  min={0}
                  max={1048576}
                  value={base}
                  onChange={(e) => setBase(Number(e.target.value))}
                />
              </label>
              <label>
                {tr("信号字节序")}
                <Select
                  disabled={busy || locked}
                  value={endian}
                  onValueChange={(value) => {
                    setEndian(value as "be" | "le");
                    invalidate();
                  }}
                >
                  <SelectTrigger className="w-full">
                    {endian === "be" ? tr("大端 BE") : tr("小端 LE")}
                  </SelectTrigger>
                  <SelectContent position="popper" align="start">
                    <SelectItem value="be">{tr("大端 BE")}</SelectItem>
                    <SelectItem value="le">{tr("小端 LE")}</SelectItem>
                  </SelectContent>
                </Select>
              </label>
              <label>
                {tr("载荷长度（字节，可选）")}
                <Input
                  type="number"
                  min={1}
                  max={1048576}
                  value={length}
                  placeholder={tr("根据最大偏移自动计算")}
                  onChange={(e) => setLength(e.target.value)}
                />
              </label>
              <label>
                {tr("写入的载荷字段")}
                <Select
                  disabled={busy || locked}
                  value={fieldId || "new-field"}
                  onValueChange={(value) => {
                    setFieldId(value === "new-field" ? "" : value);
                    invalidate();
                  }}
                >
                  <SelectTrigger className="w-full">
                    {fieldId
                      ? (template.fields.find((f) => f.id === fieldId)?.name ??
                        fieldId)
                      : tr("新建全量载荷字段")}
                  </SelectTrigger>
                  <SelectContent position="popper" align="start">
                    {template.fields
                      .filter((f) => f.kind === "hex")
                      .map((f) => (
                        <SelectItem key={f.id} value={f.id}>
                          {f.name} · {f.id}
                        </SelectItem>
                      ))}
                    <SelectItem value="new-field">
                      {tr("新建全量载荷字段")}
                    </SelectItem>
                  </SelectContent>
                </Select>
              </label>
              <label>
                {tr("项目号筛选（可选）")}
                <Input
                  value={projectFilter}
                  placeholder={tr("仅导入此项目号")}
                  onChange={(e) => setProjectFilter(e.target.value)}
                />
              </label>
              <label>
                {tr("包 ID 筛选（可选）")}
                <Input
                  value={packageFilter}
                  placeholder={tr("仅导入此分包")}
                  onChange={(e) => setPackageFilter(e.target.value)}
                />
              </label>
              <label className="col-span-full">
                {tr("导入用途")}
                <Select
                  disabled={busy || locked}
                  value={fullTableMode ? "full" : "binary"}
                  onValueChange={(value) => {
                    setFullTableMode(value === "full");
                    invalidate();
                  }}
                >
                  <SelectTrigger
                    aria-label={tr("点表导入用途")}
                    className="w-full"
                  >
                    {fullTableMode
                      ? tr(
                          "多包全量信号表（Kafka JSON 直发，保留全部包 VID 与默认值）",
                        )
                      : tr(
                          "单包二进制载荷（TCP / UDP 组包，校验单包字节与位偏移）",
                        )}
                  </SelectTrigger>
                  <SelectContent position="popper" align="start">
                    <SelectItem value="binary">
                      {tr(
                        "单包二进制载荷（TCP / UDP 组包，校验单包字节与位偏移）",
                      )}
                    </SelectItem>
                    <SelectItem value="full">
                      {tr(
                        "多包全量信号表（Kafka JSON 直发，保留全部包 VID 与默认值）",
                      )}
                    </SelectItem>
                  </SelectContent>
                </Select>
              </label>
            </div>
            <p className="help-text">
              {tr(
                "默认值不计为导入错误：空白、格式不符或超出类型范围的默认值自动按 0 处理；默认位值冲突也按 0 处理并在表格中提示。",
              )}
            </p>
            <p className="help-text">
              {tr(
                "自动长度只覆盖最后一个信号；帧末尾有预留区时请指定完整载荷长度。只导入信号和默认载荷，项目号、帧序号、长度范围及 CRC 请在下方报文结构中核对；不同包 ID 具有独立布局时请先筛选分包。",
              )}
            </p>
          </details>
          <Button
            disabled={busy || locked || !validHeader || !!missingColumns.length}
            onClick={() => void inspect()}
          >
            {tr("检查并预览导入结果")}
          </Button>
        </fieldset>
      )}
      {error && (
        <p className="console-error" role="alert">
          {error}
        </p>
      )}
      {report && (
        <div className="point-import-report">
          <h3>{tr("4. 检查结果与应用")}</h3>
          <p>
            {report.signals.length} {tr("个信号")}
            {fullTableMode
              ? tr("（多包全量表 · Kafka JSON）")
              : ` · ${report.payloadLength} 字节载荷`}{" "}
            {tr("· 跳过")} {report.skippedRows} {tr("行 ·")}{" "}
            {report.warningCount} {tr("条提示 ·")} {report.errorCount}{" "}
            {tr("个错误")}
          </p>
          <SignalBitOffsetWarnings
            warnings={report.bitOffsetWarnings ?? []}
            file={file}
            sheet={sheet}
          />
          <SignalImportConflicts
            conflicts={report.locationConflicts}
            file={file}
            sheet={sheet}
          />
          <SignalImportConflicts
            conflicts={report.defaultValueConflicts ?? []}
            category="default"
            file={file}
            sheet={sheet}
          />
          <p className="help-text">
            {tr("当前项目")} {project.cases.length}{" "}
            {tr("个用例：按 VID 和数据类型保留")} {migration?.retained}{" "}
            {tr("个已选值 / 生成规则，移除")} {migration?.removed}{" "}
            {tr("个不匹配的已选信号。未选择的信号使用新 Excel 默认值。")}
          </p>
          {!!report.errorCount && (
            <details open>
              <summary>{tr("导入错误（显示前100条）")}</summary>
              <ul>
                {report.errors.map((e, i) => (
                  <li key={i}>{e}</li>
                ))}
              </ul>
            </details>
          )}
          {!!report.warningCount && (
            <details>
              <summary>
                {tr("导入提示（含默认值、位偏移，显示前100条）")}
              </summary>
              <ul>
                {report.warnings.map((e, i) => (
                  <li key={i}>{e}</li>
                ))}
              </ul>
            </details>
          )}
          <div className="point-preview">
            <table>
              <thead>
                <tr>
                  <th>VID</th>
                  <th>{tr("名称")}</th>
                  <th>{tr("类型")}</th>
                  <th>{tr("字节 / 位")}</th>
                </tr>
              </thead>
              <tbody>
                {report.signals.slice(0, 8).map((s) => (
                  <tr key={s.row}>
                    <td>{s.id}</td>
                    <td>{s.name}</td>
                    <td>{s.kind}</td>
                    <td>
                      {s.offset} / {s.bit}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <label className="col-span-full">
              {tr("导入用途")}
              <Select
                disabled={busy || locked}
                value={fullTableMode ? "full" : "binary"}
                onValueChange={(value) => {
                  setFullTableMode(value === "full");
                  invalidate();
                }}
              >
                <SelectTrigger
                  aria-label={tr("点表导入用途")}
                  className="w-full"
                >
                  {fullTableMode
                    ? tr(
                        "多包全量信号表（Kafka JSON 直发，保留全部包 VID 与默认值）",
                      )
                    : tr(
                        "单包二进制载荷（TCP / UDP 组包，校验单包字节与位偏移）",
                      )}
                </SelectTrigger>
                <SelectContent position="popper" align="start">
                  <SelectItem value="binary">
                    {tr(
                      "单包二进制载荷（TCP / UDP 组包，校验单包字节与位偏移）",
                    )}
                  </SelectItem>
                  <SelectItem value="full">
                    {tr(
                      "多包全量信号表（Kafka JSON 直发，保留全部包 VID 与默认值）",
                    )}
                  </SelectItem>
                </SelectContent>
              </Select>
            </label>
          </div>
          <Button
            disabled={
              busy ||
              locked ||
              !!report.errorCount ||
              !!report.locationConflicts.length ||
              applied
            }
            onClick={async () => {
              if (
                busy ||
                locked ||
                report.errorCount ||
                report.locationConflicts.length ||
                applied
              )
                return;
              setBusy(true);
              setError("");
              try {
                await onApply({
                  ...table!,
                  source: {
                    ...table!.source,
                    id: crypto.randomUUID(),
                    fieldId: fieldId || crypto.randomUUID(),
                  },
                });
                setApplied(true);
              } catch (e) {
                setError(String(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            {applied
              ? tr("已应用到当前项目")
              : busy
                ? tr("保存中…")
                : tr("应用到当前项目")}
          </Button>
        </div>
      )}
    </section>
  );
}
