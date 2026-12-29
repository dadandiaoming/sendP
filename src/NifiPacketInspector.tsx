import { useEffect, useMemo, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { FileArchive, FileSpreadsheet, Search, Upload } from "lucide-react";
import type { Pma8tSignal } from "./pma8tSignals";
import {
  chooseHeader,
  columnLabels,
  excelColumnName,
  mapColumns,
  requiredColumns,
} from "./pointImport";
import type { ColumnKey, SheetPreview } from "./pointImport";
import { loadNifiCatalog, saveNifiCatalog } from "./nifiCatalog";
import type { NifiCatalog } from "./nifiCatalog";
import {
  byteHex,
  NIFI_FILE_LIMIT,
  normalizeTrain,
  parseFrameSerialIds,
  parseVids,
} from "./nifiDecoder";
import {
  CAPTURE_FILE_LIMIT,
  captureLocations,
  isCaptureFile,
} from "./pcapDecoder";
import { parseNifiParallel, queryNifiParallel } from "./nifiParallel";
import type { WorkerInit } from "./nifiParallel";
import type { NifiBatchResult, NifiSource } from "./nifiDecoder";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import "./nifiDecoder.css";

function Choice({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
}) {
  return (
    <label>
      {label}
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger aria-label={label} className="w-full">
          {options.find((o) => o.value === value)?.label ?? "请选择"}
        </SelectTrigger>
        <SelectContent>
          {options.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </label>
  );
}
function CaptureDetails({ frame }: { frame?: NifiSource["frames"][number] }) {
  const capture = frame?.capture;
  if (!capture) return null;
  return (
    <small className="nifi-capture-details">
      {capture.transport} · 抓包 #
      {capture.packetNumbers.slice(0, 8).join(", #")}
      {capture.packetNumbers.length > 8
        ? ` 等 ${capture.packetNumbers.length} 个包`
        : ""}
      <br />
      {capture.endpoint}
      <br />
      抓包时间（UTC）{capture.capturedAt}
      {capture.encoding === "base64" ? " · Base64 解码" : ""}
    </small>
  );
}
const pageSize = 100;
const hexPageSize = 256;
export default function NifiDecoder({
  projectId,
  projectName,
  projectSignals = [],
}: {
  projectId: string;
  projectName: string;
  projectSignals?: Pma8tSignal[];
}) {
  const [catalog, setCatalog] = useState<NifiCatalog>();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [sheets, setSheets] = useState<SheetPreview[]>([]);
  const [sheet, setSheet] = useState("");
  const [header, setHeader] = useState(1);
  const [columns, setColumns] = useState<Partial<Record<ColumnKey, number>>>(
    {},
  );
  const [endian, setEndian] = useState("be");
  const [relative, setRelative] = useState("absolute");
  const [workbookName, setWorkbookName] = useState("");
  const workbook = useRef<number[]>([]);
  const excelInput = useRef<HTMLInputElement>(null);
  const packetInput = useRef<HTMLInputElement>(null);
  const [sources, setSources] = useState<NifiSource[]>([]);
  const [packetPage, setPacketPage] = useState(0);
  const [packetSerialFilter, setPacketSerialFilter] = useState("all");
  const [packetTrainFilter, setPacketTrainFilter] = useState("all");
  const [importName, setImportName] = useState("");
  const [format, setFormat] = useState("auto");
  const [query, setQuery] = useState("");
  const [train, setTrain] = useState("");
  const [frameSerialQuery, setFrameSerialQuery] = useState("");
  const [progress, setProgress] = useState("");
  const taskController = useRef<AbortController | null>(null);
  useEffect(() => () => taskController.current?.abort(), []);
  function taskOptions(label: string) {
    taskController.current?.abort();
    const controller = new AbortController();
    taskController.current = controller;
    return {
      signal: controller.signal,
      progress: (done: number, total: number) =>
        setProgress(`${label}：${done} / ${total} 个任务`),
    };
  }
  const [vids, setVids] = useState<string[]>([]);
  const [results, setResults] = useState<NifiBatchResult[]>([]);
  const [filter, setFilter] = useState("all");
  const [fileFilter, setFileFilter] = useState("all");
  const [serialFilter, setSerialFilter] = useState("all");
  const [resultPage, setResultPage] = useState(0);
  const [selected, setSelected] = useState<NifiBatchResult>();
  const [hexPage, setHexPage] = useState(0);
  const [detailOpen, setDetailOpen] = useState(false);
  const [resultsOpen, setResultsOpen] = useState(false);
  const activeSignals = catalog?.signals ?? projectSignals;
  useEffect(() => {
    let stale = false;
    void loadNifiCatalog(projectId)
      .then((value) => {
        if (!stale) setCatalog(value);
      })
      .catch((e) => {
        if (!stale) setError(`读取项目解析表失败：${String(e)}`);
      })
      .finally(() => {
        if (!stale) setLoading(false);
      });
    return () => {
      stale = true;
    };
  }, [projectId]);
  function clearResults() {
    setResults([]);
    setVids([]);
    setSelected(undefined);
    setDetailOpen(false);
    setResultsOpen(false);
    setSerialFilter("all");
    setResultPage(0);
  }
  function mapHeader(name: string, row: number, previews = sheets) {
    setSheet(name);
    setHeader(row);
    setColumns(
      mapColumns(previews.find((s) => s.name === name)?.preview[row - 1] ?? []),
    );
  }
  async function readWorkbook(file: File) {
    setError("");
    setNotice("");
    setProgress("");
    setBusy(true);
    try {
      if (!isTauri())
        throw new Error("请在 SendP 桌面应用中导入 Excel 全量表。");
      if (file.size > NIFI_FILE_LIMIT)
        throw new Error("Excel 全量表不能超过 16 MiB。");
      const bytes = Array.from(new Uint8Array(await file.arrayBuffer()));
      const preview = await invoke<SheetPreview[]>("inspect_signal_workbook", {
        bytes,
      });
      const best = chooseHeader(preview);
      workbook.current = bytes;
      setWorkbookName(file.name);
      setSheets(preview);
      mapHeader(best.sheet, best.row, preview);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  async function importCatalog() {
    setBusy(true);
    setError("");
    setNotice("");
    setProgress("");
    try {
      if (requiredColumns.some((key) => columns[key] === undefined))
        throw new Error("请映射 VID、数据类型、字节偏移和包 ID 列。");
      const report = await invoke<{
        signals: Pma8tSignal[];
        errors: string[];
        errorCount: number;
      }>("import_decode_catalog", {
        bytes: workbook.current,
        options: {
          sheet,
          headerRow: header,
          columns,
          baseOffset: 35,
          relativeOffsets: relative === "relative",
          endian,
          payloadLength: null,
          fallbackDefaults: true,
          projectFilter: "",
          packageFilter: "",
        },
      });
      if (report.errorCount)
        throw new Error(
          `全量表有 ${report.errorCount} 个错误，未应用：\n${report.errors.join("\n")}`,
        );
      const next = {
        projectId,
        name: workbookName,
        sheet,
        signals: report.signals.map((s) => ({
          ...s,
          endian: endian as "be" | "le",
        })),
      };
      // Commit only after persistence succeeds, so the visible source is the saved source.
      await saveNifiCatalog(next);
      setCatalog(next);
      clearResults();
      setSheets([]);
      workbook.current = [];
      setNotice(
        `已保存 ${next.signals.length} 个信号定义，供项目“${projectName}”解析使用。`,
      );
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  async function importPackets(files: File[]) {
    if (!files.length) return;
    setBusy(true);
    setError("");
    setNotice("");
    setProgress("");
    try {
      const entries: {
        name: string;
        bytes: Uint8Array;
        error?: string | null;
      }[] = [];
      let total = 0;
      for (const file of files) {
        if (/\.zip$/i.test(file.name)) {
          if (!isTauri())
            throw new Error("请在 SendP 桌面应用中导入 ZIP 压缩包。");
          if (file.size > 64 * 1024 * 1024)
            throw new Error("ZIP 不能超过 64 MiB。");
          const unpacked = await invoke<
            { name: string; bytes: number[]; error?: string | null }[]
          >("import_nifi_zip", {
            bytes: Array.from(new Uint8Array(await file.arrayBuffer())),
          });
          for (const entry of unpacked) {
            total += entry.bytes.length;
            if (total > 64 * 1024 * 1024)
              throw new Error("一次导入的原始文件总大小不能超过 64 MiB。");
            entries.push({
              ...entry,
              name: `${file.name}/${entry.name}`,
              bytes: Uint8Array.from(entry.bytes),
            });
          }
        } else {
          const capture =
            /\.(?:pcap|pcapng|cap)$/i.test(file.name) ||
            isCaptureFile(new Uint8Array(await file.slice(0, 4).arrayBuffer()));
          const limit = capture ? CAPTURE_FILE_LIMIT : NIFI_FILE_LIMIT;
          if (file.size > limit) {
            entries.push({
              name: file.name,
              bytes: new Uint8Array(),
              error: capture ? "抓包文件超过 64 MiB" : "原始文件超过 16 MiB",
            });
            continue;
          }
          total += file.size;
          if (total > 64 * 1024 * 1024)
            throw new Error("一次导入的原始文件总大小不能超过 64 MiB。");
          entries.push({
            name: file.name,
            bytes: new Uint8Array(await file.arrayBuffer()),
          });
        }
        if (entries.length > 1000)
          throw new Error("一次最多导入 1000 个文件。");
      }
      const parsed = await parseNifiParallel(
        entries,
        format as WorkerInit["format"],
        taskOptions("并行解析文件"),
      );
      setSources(parsed);
      setPacketPage(0);
      setPacketSerialFilter("all");
      setPacketTrainFilter("all");
      setImportName(files.map((f) => f.name).join("、"));
      clearResults();
      setFileFilter("all");
      setNotice(
        `已导入 ${parsed.filter((s) => !s.error).length} 个有效文件，${parsed.filter((s) => s.error).length} 个文件读取失败。`,
      );
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  const [exporting, setExporting] = useState(false);
  const [exportStatus, setExportStatus] = useState("");
  async function exportResults() {
    setExporting(true);
    setExportStatus("");
    try {
      const { resultWorkbook } = await import("./nifiExcel");
      const bytes = await resultWorkbook(visible);
      const name =
        "SendP-解析结果-" +
        new Date().toISOString().replace(/[:.]/g, "-") +
        ".xlsx";
      if (isTauri()) {
        const path = await invoke<string | null>("export_xlsx", {
          name,
          bytes: Array.from(bytes),
        });
        if (!path) return;
      } else {
        const url = URL.createObjectURL(
          new Blob([bytes], {
            type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          }),
        );
        const link = document.createElement("a");
        link.href = url;
        link.download = name;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
      }
      setExportStatus(`已导出 ${visible.length} 条结果`);
    } catch (e) {
      setExportStatus(`导出失败：${String(e)}`);
    } finally {
      setExporting(false);
    }
  }
  function showResult(r: NifiBatchResult) {
    if (r.status !== "ok" || r.offset === undefined) return;
    setSelected(r);
    setHexPage(Math.floor(r.offset / hexPageSize));
    setResultsOpen(false);
    setDetailOpen(true);
  }
  async function search() {
    setExportStatus("");
    setError("");
    setNotice("");
    setProgress("");
    setBusy(true);
    // Let the busy state paint before decoding the batch.
    await new Promise((resolve) => setTimeout(resolve, 0));
    try {
      const nextVids = parseVids(query);
      if (!nextVids.length) throw new Error("请输入至少一个 VID。");
      if (!activeSignals.length)
        throw new Error("请先导入当前项目的解析全量表。");
      if (!sources.some((s) => s.frames.length))
        throw new Error("请先导入有效的 NiFi 原始文件、PCAP 或 ZIP。");
      const targetTrain = normalizeTrain(train);
      const frameSerialIds = parseFrameSerialIds(frameSerialQuery);
      const next = await queryNifiParallel(
        sources,
        activeSignals,
        nextVids,
        targetTrain,
        { ...taskOptions("并行查询信号"), frameSerialIds },
      );
      setVids(nextVids);
      setResults(next);
      setResultPage(0);
      setFilter("all");
      setSerialFilter("all");
      const first = next.find((r) => r.status === "ok");
      setSelected(first);
      setHexPage(Math.floor((first?.offset ?? 0) / hexPageSize));
      setDetailOpen(Boolean(first));
      setResultsOpen(!first && next.length > 0);
    } catch (e) {
      clearResults();
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  const { packetCount, packetSerialOptions, packetTrainOptions } =
    useMemo(() => {
      let total = 0;
      const serialCounts = new Map<number, number>();
      const trainCounts = new Map<string, number>();
      for (const source of sources) {
        total += source.frames.length;
        for (const frame of source.frames) {
          serialCounts.set(
            frame.frameSerialId,
            (serialCounts.get(frame.frameSerialId) ?? 0) + 1,
          );
          const trainKey = frame.train || "__empty__";
          trainCounts.set(trainKey, (trainCounts.get(trainKey) ?? 0) + 1);
        }
      }
      return {
        packetCount: total,
        packetSerialOptions: [...serialCounts.entries()]
          .sort((a, b) => a[0] - b[0])
          .map(([id, count]) => ({
            value: String(id),
            label: `帧序列号 ${id}（包 ID ${id + 1} · ${count} 包）`,
          })),
        packetTrainOptions: [...trainCounts.entries()]
          .sort((a, b) => a[0].localeCompare(b[0]))
          .map(([key, count]) => ({
            value: key,
            label: `${key === "__empty__" ? "未识别车号" : `车号 ${key}`}（${count} 包）`,
          })),
      };
    }, [sources]);
  const { filteredPacketCount, packetRows } = useMemo(() => {
    const targetSerial =
      packetSerialFilter === "all" ? undefined : Number(packetSerialFilter);
    const start = packetPage * 50;
    let matched = 0;
    const rows: {
      sourceIndex: number;
      frameIndex: number;
      name: string;
      frame: NifiSource["frames"][number];
    }[] = [];
    for (const [sourceIndex, source] of sources.entries()) {
      for (
        let frameIndex = 0;
        frameIndex < source.frames.length;
        frameIndex++
      ) {
        const frame = source.frames[frameIndex];
        if (targetSerial !== undefined && frame.frameSerialId !== targetSerial)
          continue;
        if (
          packetTrainFilter !== "all" &&
          (frame.train || "__empty__") !== packetTrainFilter
        )
          continue;
        if (matched >= start && rows.length < 50) {
          rows.push({
            sourceIndex,
            frameIndex,
            name: source.name,
            frame,
          });
        }
        matched++;
      }
    }
    return { filteredPacketCount: matched, packetRows: rows };
  }, [sources, packetPage, packetSerialFilter, packetTrainFilter]);
  const serialPreview = useMemo(() => {
    try {
      return parseFrameSerialIds(frameSerialQuery);
    } catch {
      return undefined;
    }
  }, [frameSerialQuery]);
  const resultSerialIds = useMemo(() => {
    const ids = new Set<number>();
    for (const r of results) ids.add(r.frameSerialId);
    return [...ids].sort((a, b) => a - b);
  }, [results]);
  const visible = useMemo(
    () =>
      results.filter(
        (r) =>
          (filter === "all" ||
            (filter === "hits" ? r.status === "ok" : r.status !== "ok")) &&
          (fileFilter === "all" || r.sourceIndex === Number(fileFilter)) &&
          (serialFilter === "all" || r.frameSerialId === Number(serialFilter)),
      ),
    [results, filter, fileFilter, serialFilter],
  );
  const summary = useMemo(() => {
    const hits = new Map<string, { count: number; files: Set<number> }>();
    for (const r of results)
      if (r.status === "ok") {
        const value = hits.get(r.vid) ?? { count: 0, files: new Set<number>() };
        value.count++;
        value.files.add(r.sourceIndex);
        hits.set(r.vid, value);
      }
    return vids.map((vid) => ({ vid, ...hits.get(vid) }));
  }, [results, vids]);
  const frame =
    selected && sources[selected.sourceIndex]?.frames[selected.frameIndex];
  const hexStart = hexPage * hexPageSize;
  const hitCount = results.filter((r) => r.status === "ok").length;
  const absentCount = results.filter((r) => r.status === "absent").length;
  const selectedByte =
    selected?.offset !== undefined && frame
      ? frame.bytes[selected.offset]
      : undefined;
  return (
    <div className="nifi-decoder">
      <p className="help-text">
        按当前项目全量表批量查询 VID。支持 ZIP 内多文件、多包、PCAP/PCAPNG
        抓包和单个原始文件；查询结果保留完整文件路径。原始数据仅在本地解析。
      </p>
      <section
        className="panel nifi-section"
        aria-labelledby="nifi-catalog-title"
      >
        <div className="panel-heading">
          <div>
            <FileSpreadsheet size={18} />
            <h2 id="nifi-catalog-title">项目解析全量表</h2>
          </div>
          <Button
            variant="outline"
            disabled={busy || loading}
            onClick={() => excelInput.current?.click()}
          >
            <Upload size={16} />
            导入全量表
          </Button>
        </div>
        <input
          ref={excelInput}
          type="file"
          accept=".xlsx,.xls"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void readWorkbook(file);
          }}
        />
        <p>
          {loading
            ? "正在加载项目解析表…"
            : catalog
              ? `${catalog.name} · ${catalog.sheet} · ${catalog.signals.length} 个信号`
              : activeSignals.length
                ? `使用当前项目点表 · ${activeSignals.length} 个信号`
                : "尚未导入全量表。请导入包含所有包 ID 的信号定义。"}
        </p>
        <p className="help-text">
          解析表按项目保存在本机，可独立于发送点表导入。必须包含包
          ID；旧点表缺少包 ID 时需要重新导入。相同偏移可属于不同分包。
        </p>
        {sheets.length > 0 && (
          <div className="nifi-import-config">
            <div className="nifi-grid">
              <Choice
                label="工作表"
                value={sheet}
                onChange={(v) => mapHeader(v, 1)}
                options={sheets.map((s) => ({ value: s.name, label: s.name }))}
              />
              <label>
                表头行（前 30 行）
                <Input
                  type="number"
                  min={1}
                  max={30}
                  value={header}
                  onChange={(e) => mapHeader(sheet, Number(e.target.value))}
                />
              </label>
              <Choice
                label="全量表偏移规则"
                value={relative}
                onChange={setRelative}
                options={[
                  { value: "absolute", label: "整包绝对偏移（从 0 起）" },
                  { value: "relative", label: "载荷相对偏移（加 35）" },
                ]}
              />
              <Choice
                label="信号字节序"
                value={endian}
                onChange={setEndian}
                options={[
                  { value: "be", label: "大端 BE" },
                  { value: "le", label: "小端 LE" },
                ]}
              />
            </div>
            <details>
              <summary>列映射（已自动识别，可调整）</summary>
              <div className="nifi-grid">
                {(Object.keys(columnLabels) as ColumnKey[])
                  .filter((k) => k !== "default")
                  .map((key) => (
                    <Choice
                      key={key}
                      label={columnLabels[key]}
                      value={
                        columns[key] === undefined
                          ? "none"
                          : String(columns[key])
                      }
                      onChange={(v) =>
                        setColumns((old) => {
                          const next = { ...old };
                          if (v === "none") delete next[key];
                          else next[key] = Number(v);
                          return next;
                        })
                      }
                      options={[
                        { value: "none", label: "不使用" },
                        ...Array.from(
                          {
                            length:
                              sheets.find((s) => s.name === sheet)?.columns ??
                              0,
                          },
                          (_, index) => ({
                            value: String(index),
                            label: `${excelColumnName(index)} · ${sheets.find((s) => s.name === sheet)?.preview[header - 1]?.[index] || "未命名"}`,
                          }),
                        ),
                      ]}
                    />
                  ))}
              </div>
            </details>
            <Button
              disabled={
                busy || !Number.isInteger(header) || header < 1 || header > 30
              }
              onClick={() => void importCatalog()}
            >
              保存为本项目解析表
            </Button>
          </div>
        )}
      </section>
      <section
        className="panel nifi-section"
        aria-labelledby="nifi-files-title"
      >
        <div className="panel-heading">
          <div>
            <FileArchive size={18} />
            <h2 id="nifi-files-title">原始报文文件</h2>
          </div>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => packetInput.current?.click()}
          >
            <Upload size={16} />
            导入文件 / PCAP / ZIP
          </Button>
        </div>
        <input
          ref={packetInput}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            e.target.value = "";
            void importPackets(files);
          }}
        />
        <div className="nifi-grid">
          <Choice
            label="导入格式（下次导入生效）"
            value={format}
            onChange={setFormat}
            options={[
              {
                value: "auto",
                label: "自动识别：二进制 / HEX / Base64 / PCAP",
              },
              { value: "binary", label: "原始二进制" },
              { value: "hex", label: "HEX 文本" },
              { value: "base64", label: "Base64 单行或多行" },
              { value: "pcap", label: "PCAP / PCAPNG 抓包" },
            ]}
          />
        </div>
        <p>
          {sources.length
            ? `${importName} · ${sources.length} 个文件 · ${sources.reduce((n, s) => n + s.frames.length, 0)} 个包`
            : "选择 PCAP、PCAPNG、ZIP 或多个原始文件；支持 TCP 重组、UDP 及 Base64 载荷。"}
        </p>
        <p className="help-text">
          协议：AA AB AC / BA BB BC；35 字节头，帧序列号位于偏移 23（全量表包 ID
          = 帧序列号 + 1），总包数位于偏移 24，载荷长度位于
          33–34（BE）。时间取自 25–32，毫秒为高字节 × 100 +
          低字节；时区未指定，CRC 暂不校验。ZIP ≤ 64 MiB，解压总量 ≤ 64
          MiB，最多 1000 个文件。抓包单文件 ≤ 64 MiB，原始文件 ≤ 16 MiB。
        </p>
        {packetCount > 0 && (
          <div className="nifi-packet-overview" aria-label="导入报文信息">
            <h3>
              已识别的报文 ·{" "}
              {filteredPacketCount === packetCount
                ? `${packetCount} 个包`
                : `${filteredPacketCount} / ${packetCount} 个包`}
            </h3>
            <p className="help-text">
              导入后自动读取车号、帧序列号（对应包
              ID）和报文时间，可先按帧序列号筛选预览，或直接填写下方查询条件。
            </p>
            <div className="nifi-grid">
              <Choice
                label="报文帧序列号筛选"
                value={packetSerialFilter}
                onChange={(v) => {
                  setPacketSerialFilter(v);
                  setPacketPage(0);
                }}
                options={[
                  { value: "all", label: "全部帧序列号" },
                  ...packetSerialOptions,
                ]}
              />
              <Choice
                label="报文车号筛选"
                value={packetTrainFilter}
                onChange={(v) => {
                  setPacketTrainFilter(v);
                  setPacketPage(0);
                }}
                options={[
                  { value: "all", label: "全部车号" },
                  ...packetTrainOptions,
                ]}
              />
            </div>
            <div className="nifi-table-wrap">
              <table className="nifi-table nifi-packet-table">
                <thead>
                  <tr>
                    <th>NiFi 文件</th>
                    <th>车号</th>
                    <th>帧序列号 / 包 ID</th>
                    <th>报文时间</th>
                    <th>文件内包序号</th>
                  </tr>
                </thead>
                <tbody>
                  {packetRows.map(
                    ({ sourceIndex, frameIndex, name, frame }) => (
                      <tr key={`${sourceIndex}/${frameIndex}`}>
                        <td className="nifi-file-name">
                          {name}
                          <CaptureDetails frame={frame} />
                        </td>
                        <td>
                          <strong>{frame.train || "未识别车号"}</strong>
                        </td>
                        <td className="nifi-numeric">
                          帧序列号 {frame.frameSerialId} · 包 ID{" "}
                          {frame.packageId}
                          <small>
                            {frame.totalPackages > 0
                              ? `共 ${frame.totalPackages} 包`
                              : "总包数 0"}
                          </small>
                        </td>
                        <td className="nifi-time">
                          {frame.timestamp}
                          {frame.timeError && <small>{frame.timeError}</small>}
                        </td>
                        <td className="nifi-numeric">第 {frameIndex + 1} 包</td>
                      </tr>
                    ),
                  )}
                  {!packetRows.length && (
                    <tr>
                      <td colSpan={5}>当前筛选下没有报文。</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            {filteredPacketCount > 50 && (
              <div className="nifi-toolbar">
                <Button
                  variant="outline"
                  disabled={packetPage === 0}
                  onClick={() => setPacketPage((page) => page - 1)}
                >
                  上一页报文
                </Button>
                <span>
                  第 {packetPage + 1} / {Math.ceil(filteredPacketCount / 50)} 页
                </span>
                <Button
                  variant="outline"
                  disabled={(packetPage + 1) * 50 >= filteredPacketCount}
                  onClick={() => setPacketPage((page) => page + 1)}
                >
                  下一页报文
                </Button>
              </div>
            )}
          </div>
        )}
        {sources.some((s) => s.warnings?.length) && (
          <details className="nifi-capture-warnings">
            <summary>抓包解析提示（缺段、截断或不支持的数据）</summary>
            {sources
              .filter((s) => s.warnings?.length)
              .map((source, i) => (
                <div key={i}>
                  <strong>{source.name}</strong>
                  <ul>
                    {source.warnings!.map((warning, j) => (
                      <li key={j}>{warning}</li>
                    ))}
                  </ul>
                </div>
              ))}
          </details>
        )}
        {sources.some((s) => s.error) && (
          <details className="nifi-file-errors">
            <summary>
              查看 {sources.filter((s) => s.error).length} 个失败文件
            </summary>
            <ul>
              {sources
                .filter((s) => s.error)
                .map((s, i) => (
                  <li key={i}>
                    <strong>{s.name}</strong>：{s.error}
                  </li>
                ))}
            </ul>
          </details>
        )}
      </section>
      <section
        className="panel nifi-section"
        aria-labelledby="nifi-query-title"
      >
        <div className="panel-heading">
          <div>
            <Search size={18} />
            <h2 id="nifi-query-title">批量查询 VID</h2>
          </div>
        </div>
        <div className="nifi-grid">
          <label>
            车号 *
            <Input
              aria-label="查询车号"
              inputMode="numeric"
              maxLength={4}
              placeholder="例如 15 或 0015"
              disabled={busy}
              value={train}
              onChange={(e) => {
                setTrain(e.target.value);
                clearResults();
              }}
            />
          </label>
          <label>
            帧序列号（可选）
            <Input
              aria-label="查询帧序列号"
              placeholder="留空查询全部帧；例如 0 或 0, 1"
              disabled={busy}
              value={frameSerialQuery}
              onChange={(e) => {
                setFrameSerialQuery(e.target.value);
                clearResults();
              }}
            />
            <small className="help-text">
              {serialPreview?.length
                ? `将筛选报文偏移 23 帧序列号 ${serialPreview.join("、")}（对应全量表包 ID ${serialPreview.map((n) => n + 1).join("、")}）。`
                : "匹配报文偏移 23（0–255），多个用逗号或空格分隔；全量表包 ID = 帧序列号 + 1（如 0 对应包 ID 1）。"}
            </small>
          </label>
        </div>
        <label>
          VID 列表
          <Textarea
            aria-label="批量查询 VID"
            rows={4}
            disabled={busy}
            placeholder="粘贴多个 VID，用换行、空格、逗号或分号分隔"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              clearResults();
            }}
          />
        </label>
        <div className="nifi-toolbar">
          <Button disabled={busy || loading} onClick={() => void search()}>
            <Search size={16} />
            {busy ? "处理中…" : "批量解析全部文件"}
          </Button>
          {results.length > 0 && (
            <Button variant="outline" onClick={() => setResultsOpen(true)}>
              查看本次结果（{results.length}）
            </Button>
          )}
          <span className="help-text">
            每次最多 1000 个 VID；重复输入自动去重。
          </span>
        </div>
      </section>
      {progress && (
        <p className="help-text" role="status">
          {progress}
          {busy && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => taskController.current?.abort()}
            >
              取消任务
            </Button>
          )}
        </p>
      )}
      {error && (
        <pre className="nifi-error" role="alert">
          {error}
        </pre>
      )}
      {notice && (
        <p className="help-text" role="status">
          {notice}
        </p>
      )}
      {results.length > 0 && (
        <>
          <Dialog open={resultsOpen} onOpenChange={setResultsOpen}>
            <DialogContent className="nifi-detail-dialog">
              <DialogHeader className="nifi-detail-header">
                <DialogTitle>批量解析结果</DialogTitle>
                <DialogDescription>
                  {hitCount} 条命中 · {absentCount} 条信号不在对应包里面 · 共{" "}
                  {results.length} 条
                </DialogDescription>
              </DialogHeader>
              <div className="nifi-section nifi-detail-body">
                <details>
                  <summary>逐 VID 汇总（{vids.length} 个信号）</summary>
                  <ul className="nifi-summary">
                    {summary.map((s) => (
                      <li key={s.vid}>
                        <code>{s.vid}</code>
                        <span>
                          {s.count
                            ? `在 ${s.files?.size} 个文件中找到 ${s.count} 条记录`
                            : "未找到可解析值，请查看逐包状态和失败文件"}
                        </span>
                      </li>
                    ))}
                  </ul>
                </details>
                <div className="nifi-grid">
                  <Choice
                    label="结果筛选"
                    value={filter}
                    onChange={(v) => {
                      setFilter(v);
                      setResultPage(0);
                    }}
                    options={[
                      { value: "all", label: "全部结果（含不在包内）" },
                      { value: "hits", label: "仅显示找到的值" },
                      { value: "other", label: "仅显示未命中 / 异常" },
                    ]}
                  />
                  <Choice
                    label="结果帧序列号筛选"
                    value={serialFilter}
                    onChange={(v) => {
                      setSerialFilter(v);
                      setResultPage(0);
                    }}
                    options={[
                      { value: "all", label: "全部帧序列号" },
                      ...resultSerialIds.map((id) => ({
                        value: String(id),
                        label: `帧序列号 ${id}（包 ID ${id + 1}）`,
                      })),
                    ]}
                  />
                  <Choice
                    label="来源文件"
                    value={fileFilter}
                    onChange={(v) => {
                      setFileFilter(v);
                      setResultPage(0);
                    }}
                    options={[
                      { value: "all", label: "全部文件" },
                      ...sources.map((s, i) => ({
                        value: String(i),
                        label: s.name,
                      })),
                    ]}
                  />
                </div>
                <div className="nifi-toolbar">
                  <Button
                    variant="outline"
                    disabled={exporting || !visible.length}
                    onClick={exportResults}
                  >
                    <FileSpreadsheet size={16} />
                    {exporting ? "正在导出…" : "导出 Excel"}（{visible.length}{" "}
                    条）
                  </Button>
                  <span role="status">{exportStatus}</span>
                </div>
                <div className="nifi-table-wrap">
                  <table className="nifi-table nifi-result-table">
                    <thead>
                      <tr>
                        <th>VID / 信号</th>
                        <th>NiFi 文件 / 包</th>
                        <th>车号</th>
                        <th>报文时间</th>
                        <th>解析值</th>
                        <th>十六进制位置</th>
                        <th>状态</th>
                      </tr>
                    </thead>
                    <tbody>
                      {visible
                        .slice(
                          resultPage * pageSize,
                          (resultPage + 1) * pageSize,
                        )
                        .map((r) => (
                          <tr
                            key={`${r.sourceIndex}/${r.frameIndex}/${r.vid}`}
                            data-hit={r.status === "ok"}
                            onClick={() => showResult(r)}
                            data-selected={selected === r}
                          >
                            <td>
                              <code>{r.vid}</code>
                              <small>{r.signal?.name}</small>
                            </td>
                            <td className="nifi-file-name">
                              {r.fileName}
                              <CaptureDetails
                                frame={
                                  sources[r.sourceIndex]?.frames[r.frameIndex]
                                }
                              />
                              <small>
                                文件内第 {r.frameIndex + 1} 包 · 帧序列号{" "}
                                {r.frameSerialId}（包 ID {r.packageId}）
                              </small>
                            </td>
                            <td>{r.train}</td>
                            <td className="nifi-time">{r.timestamp}</td>
                            <td>
                              <strong>{r.value ?? "—"}</strong>
                            </td>
                            <td>
                              {r.status === "ok" ? (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    showResult(r);
                                  }}
                                  aria-label={`定位 ${r.vid} 在 ${r.fileName} 的十六进制位置`}
                                >
                                  0x{r.offset!.toString(16).toUpperCase()} /{" "}
                                  {r.offset}
                                  {r.signal?.kind === "BOOLEAN1"
                                    ? ` · bit ${r.signal.bit}`
                                    : ""}
                                </Button>
                              ) : (
                                "—"
                              )}
                              <small>
                                <code>{r.hex}</code>
                              </small>
                            </td>
                            <td data-status={r.status}>{r.message}</td>
                          </tr>
                        ))}
                      {!visible.length && (
                        <tr>
                          <td colSpan={7}>当前筛选下没有结果。</td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
                <div className="nifi-toolbar">
                  <Button
                    variant="outline"
                    disabled={resultPage === 0}
                    onClick={() => setResultPage((p) => p - 1)}
                  >
                    上一页
                  </Button>
                  <span>
                    第 {resultPage + 1} /{" "}
                    {Math.max(1, Math.ceil(visible.length / pageSize))} 页 ·{" "}
                    {visible.length} 条
                  </span>
                  <Button
                    variant="outline"
                    disabled={(resultPage + 1) * pageSize >= visible.length}
                    onClick={() => setResultPage((p) => p + 1)}
                  >
                    下一页
                  </Button>
                </div>
              </div>
            </DialogContent>
          </Dialog>
          {selected && frame && (
            <Dialog open={detailOpen} onOpenChange={setDetailOpen}>
              <DialogContent className="nifi-detail-dialog">
                <DialogHeader className="nifi-detail-header">
                  <DialogTitle>解析详情 · {selected.vid}</DialogTitle>
                  <DialogDescription>
                    原始十六进制 · {frame.bytes.length} B ·
                    黄色高亮为目标信号位置
                  </DialogDescription>
                  <Button
                    className="w-fit"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setDetailOpen(false);
                      setResultsOpen(true);
                    }}
                  >
                    查看全部 {results.length} 条结果
                  </Button>
                </DialogHeader>
                <div className="nifi-detail-body">
                  {absentCount > 0 && (
                    <p className="nifi-detail-notice" role="status">
                      本次查询有 {absentCount}{" "}
                      条信号不在对应包里面，请在结果列表查看各项提示。
                    </p>
                  )}
                  <p className="nifi-file-name">
                    {selected.fileName} · 第 {selected.frameIndex + 1} 包 ·
                    帧序列号 {frame.frameSerialId}（包 ID {frame.packageId}） ·{" "}
                    {frame.timestamp} · 车号 {frame.train} · 项目{" "}
                    {frame.projectCode}
                  </p>
                  <CaptureDetails frame={frame} />
                  <p>
                    解析值 <strong>{selected.value}</strong> · 整包偏移{" "}
                    {selected.offset}（0x
                    {selected.offset!.toString(16).toUpperCase()}）
                    {!frame.capture && (
                      <> · 文件字节偏移 {frame.fileOffset + selected.offset!}</>
                    )}{" "}
                    · {selected.signal?.kind} ·{" "}
                    {selected.signal?.endian === "le" ? "小端 LE" : "大端 BE"}
                  </p>
                  <p className="nifi-readout">
                    <strong>解析依据</strong>{" "}
                    {selected.signal?.kind === "BOOLEAN1"
                      ? `偏移 ${selected.offset} 处的原始字节为 0x${selected.hex}，取 bit ${selected.signal.bit} 得到 ${selected.value}。`
                      : `从偏移 ${selected.offset} 起读取 ${selected.width} 字节（${selected.hex}），按全量表的 ${selected.signal?.kind} 类型和${selected.signal?.endian === "le" ? "小端" : "大端"}字节序解析，得到 ${selected.value}。`}
                  </p>
                  {frame.capture && (
                    <div className="nifi-capture-locations">
                      <p>
                        {frame.capture.encoding === "base64"
                          ? "目标值对应的 Base64 编码范围（包含完整编码组）"
                          : "目标值在 PCAP 文件中的原始字节位置"}
                        ：
                      </p>
                      <ul>
                        {captureLocations(
                          frame,
                          selected.offset!,
                          selected.width!,
                        ).map((range, i) => (
                          <li key={i}>
                            抓包 #{range.packetNumber} · 文件偏移{" "}
                            {range.fileOffset}
                            （0x{range.fileOffset.toString(16).toUpperCase()}）
                            · {range.length} 字节
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {selected.signal?.kind === "BOOLEAN1" &&
                    selectedByte !== undefined && (
                      <div className="nifi-bits" aria-label="目标字节的位高亮">
                        <code>{byteHex(selectedByte)}</code>
                        {Array.from({ length: 8 }, (_, i) => 7 - i).map(
                          (bit) => (
                            <span
                              key={bit}
                              data-active={bit === selected.signal?.bit}
                            >
                              <small>bit {bit}</small>
                              {(selectedByte >> bit) & 1}
                            </span>
                          ),
                        )}
                      </div>
                    )}
                  {frame.timeError && (
                    <p role="alert">
                      {frame.timeError}，无法确定该包的报文时间。
                    </p>
                  )}
                  <div className="nifi-hex" aria-label="原始报文十六进制高亮">
                    <div className="nifi-hex-row nifi-hex-header">
                      <span>OFFSET</span>
                      {Array.from({ length: 16 }, (_, i) => (
                        <span key={i}>{byteHex(i)}</span>
                      ))}
                    </div>
                    {Array.from(
                      {
                        length: Math.ceil(
                          Math.min(hexPageSize, frame.bytes.length - hexStart) /
                            16,
                        ),
                      },
                      (_, row) => {
                        const start = hexStart + row * 16;
                        return (
                          <div className="nifi-hex-row" key={start}>
                            <span>
                              {start
                                .toString(16)
                                .padStart(6, "0")
                                .toUpperCase()}
                            </span>
                            {Array.from(
                              frame.bytes.subarray(
                                start,
                                Math.min(start + 16, hexStart + hexPageSize),
                              ),
                              (byte, i) => {
                                const offset = start + i,
                                  active =
                                    offset >= selected.offset! &&
                                    offset < selected.offset! + selected.width!;
                                return (
                                  <span
                                    key={offset}
                                    data-highlighted={active}
                                    title={
                                      frame.capture
                                        ? `整包偏移 ${offset} / ${captureLocations(
                                            frame,
                                            offset,
                                            1,
                                          )
                                            .map(
                                              (range) =>
                                                `抓包 #${range.packetNumber} 文件偏移 ${range.fileOffset}`,
                                            )
                                            .join("；")}`
                                        : `整包偏移 ${offset} / 文件偏移 ${frame.fileOffset + offset}`
                                    }
                                  >
                                    {active ? (
                                      <mark>{byteHex(byte)}</mark>
                                    ) : (
                                      byteHex(byte)
                                    )}
                                  </span>
                                );
                              },
                            )}
                          </div>
                        );
                      },
                    )}
                  </div>
                  <div className="nifi-toolbar">
                    <Button
                      variant="outline"
                      disabled={hexPage === 0}
                      onClick={() => setHexPage((p) => p - 1)}
                    >
                      前 256 字节
                    </Button>
                    <span>
                      {hexStart}–
                      {Math.min(frame.bytes.length, hexStart + hexPageSize) - 1}
                    </span>
                    <Button
                      variant="outline"
                      disabled={hexStart + hexPageSize >= frame.bytes.length}
                      onClick={() => setHexPage((p) => p + 1)}
                    >
                      后 256 字节
                    </Button>
                  </div>
                  <p className="help-text">
                    黄色标记为目标信号占用的原始字节。布尔信号另显示目标
                    bit；偏移从 0 起，原始文件偏移指解码后的字节流；PCAP
                    另列真实抓包文件位置，跨 TCP 段时会显示多段。
                  </p>
                </div>
              </DialogContent>
            </Dialog>
          )}
        </>
      )}
    </div>
  );
}
