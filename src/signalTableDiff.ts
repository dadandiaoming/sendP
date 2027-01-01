import ExcelJS from "exceljs";
import { defaultSignalValue } from "./pma8tSignals";
import type { Pma8tSignal } from "./pma8tSignals";
import type { PointTable } from "./pointTables";
import type { SendCase } from "./projectModel";
import type { Template } from "./types";

export type DiffSignal = {
  id: string;
  row: number;
  name: string;
  kind: string;
  packageId: string;
  offset: number;
  bit: number;
  defaultValue: string;
  system: string;
  car: string;
  port: string;
  projectCode: string;
  description: string;
  note: string;
  hasOffset: boolean;
};

export type DiffFieldKey =
  | "packageId"
  | "kind"
  | "offset"
  | "bit"
  | "defaultValue"
  | "name"
  | "system"
  | "car"
  | "port"
  | "projectCode"
  | "description"
  | "note";

export const PROTOCOL_DIFF_FIELDS: readonly DiffFieldKey[] = [
  "packageId",
  "kind",
  "offset",
  "bit",
  "defaultValue",
];

export const DIFF_FIELD_LABELS: Record<DiffFieldKey, string> = {
  packageId: "包 ID",
  kind: "数据类型",
  offset: "字节偏移",
  bit: "位偏移",
  defaultValue: "默认值",
  name: "信号名称",
  system: "子系统",
  car: "车厢",
  port: "端口",
  projectCode: "项目号",
  description: "信号描述",
  note: "注释",
};

export type FieldChange = {
  field: DiffFieldKey;
  before: string;
  after: string;
  breaking: boolean;
};

export type DiffStatus = "added" | "removed" | "modified" | "unchanged";

export type SignalDiffRow = {
  vid: string;
  status: DiffStatus;
  breaking: boolean;
  before?: DiffSignal;
  after?: DiffSignal;
  changes: FieldChange[];
  affectedCases: string[];
};

export type AffectedCaseSummary = {
  caseId: string;
  caseName: string;
  removedVids: string[];
  breakingVids: string[];
  metadataVids: string[];
};

export type SignalTableDiffResult = {
  baseLabel: string;
  targetLabel: string;
  baseCount: number;
  targetCount: number;
  addedCount: number;
  removedCount: number;
  modifiedCount: number;
  breakingModifiedCount: number;
  metadataOnlyCount: number;
  unchangedCount: number;
  rows: SignalDiffRow[];
  affectedCases: AffectedCaseSummary[];
};

export function projectCatalogToDiffSignals(
  signals: readonly Pma8tSignal[],
  template?: Template,
  table?: PointTable,
): DiffSignal[] {
  const fullTable = Boolean(table?.source.fullTable);
  const fallbackPkg = template?.profile === "pma8t-v08" ? "1" : "";
  const fallbackProj =
    table?.source.projectCode ??
    (template?.profile === "pma8t-v08" ? "PMA8T" : "");
  return signals.map((s) => {
    let defVal = s.defaultValue;
    if (defVal === undefined) {
      if (fullTable) {
        defVal = "0";
      } else {
        try {
          defVal = String(defaultSignalValue(s, table?.defaultPayloadHex));
        } catch {
          defVal = "0";
        }
      }
    }
    return {
      id: s.id.trim(),
      row: s.row,
      name: (s.name || s.id).trim(),
      kind: s.kind.trim(),
      packageId: (s.packageId ?? fallbackPkg).trim(),
      offset: s.offset,
      bit: s.kind === "BOOLEAN1" ? s.bit : 0,
      defaultValue: defVal.trim(),
      system: s.system.trim(),
      car: s.car.trim(),
      port: s.port.trim(),
      projectCode: (s.projectCode ?? fallbackProj).trim(),
      description: s.description.trim(),
      note: s.note.trim(),
      hasOffset: !fullTable || s.offset > 0,
    };
  });
}

export function importedSignalsToDiffSignals(
  signals: readonly Pma8tSignal[],
  hasOffsetColumn: boolean,
): DiffSignal[] {
  return signals.map((s) => ({
    id: s.id.trim(),
    row: s.row,
    name: (s.name || s.id).trim(),
    kind: s.kind.trim(),
    packageId: (s.packageId ?? "").trim(),
    offset: s.offset,
    bit: s.kind === "BOOLEAN1" ? s.bit : 0,
    defaultValue: (s.defaultValue ?? "0").trim(),
    system: s.system.trim(),
    car: s.car.trim(),
    port: s.port.trim(),
    projectCode: (s.projectCode ?? "").trim(),
    description: s.description.trim(),
    note: s.note.trim(),
    hasOffset: hasOffsetColumn,
  }));
}

function extractCaseVidMap(
  cases: readonly SendCase[],
  projectSignals: readonly Pma8tSignal[],
): Map<string, { caseId: string; caseName: string }[]> {
  const rowToVid = new Map<number, string>();
  for (const s of projectSignals) rowToVid.set(s.row, s.id.trim());
  const usage = new Map<string, { caseId: string; caseName: string }[]>();
  for (const item of cases) {
    const vids = new Set<string>();
    for (const key of Object.keys(item.signals)) {
      if (key.startsWith("point:")) {
        vids.add(key.slice("point:".length).trim());
      } else if (key.startsWith("pma:")) {
        const row = Number(key.slice("pma:".length));
        const vid = rowToVid.get(row);
        if (vid) vids.add(vid);
      } else if (key.startsWith("field:")) {
        vids.add(key.slice("field:".length).trim());
      }
    }
    for (const vid of vids) {
      const list = usage.get(vid) ?? [];
      list.push({ caseId: item.id, caseName: item.name });
      usage.set(vid, list);
    }
  }
  return usage;
}

function fieldText(
  signal: DiffSignal,
  field: DiffFieldKey,
  compareOffsets: boolean,
): string {
  if (field === "offset") return compareOffsets ? String(signal.offset) : "";
  if (field === "bit") {
    return compareOffsets && signal.kind === "BOOLEAN1"
      ? String(signal.bit)
      : "0";
  }
  return String(signal[field] ?? "");
}

export function diffSignalTables(options: {
  baseLabel: string;
  targetLabel: string;
  base: readonly DiffSignal[];
  target: readonly DiffSignal[];
  cases?: readonly SendCase[];
  projectSignals?: readonly Pma8tSignal[];
}): SignalTableDiffResult {
  const {
    baseLabel,
    targetLabel,
    base,
    target,
    cases = [],
    projectSignals = [],
  } = options;
  const compareOffsets =
    base.some((s) => s.hasOffset) && target.some((s) => s.hasOffset);

  const baseMap = new Map<string, DiffSignal>();
  for (const s of base) {
    if (s.id && !baseMap.has(s.id)) baseMap.set(s.id, s);
  }
  const targetMap = new Map<string, DiffSignal>();
  for (const s of target) {
    if (s.id && !targetMap.has(s.id)) targetMap.set(s.id, s);
  }

  const orderedVids: string[] = [];
  const seen = new Set<string>();
  for (const vid of baseMap.keys()) {
    seen.add(vid);
    orderedVids.push(vid);
  }
  for (const vid of targetMap.keys()) {
    if (!seen.has(vid)) {
      seen.add(vid);
      orderedVids.push(vid);
    }
  }

  const caseUsage = extractCaseVidMap(cases, projectSignals);
  const caseImpacts = new Map<string, AffectedCaseSummary>();
  const ensureCaseImpact = (caseId: string, caseName: string) => {
    let entry = caseImpacts.get(caseId);
    if (!entry) {
      entry = {
        caseId,
        caseName,
        removedVids: [],
        breakingVids: [],
        metadataVids: [],
      };
      caseImpacts.set(caseId, entry);
    }
    return entry;
  };

  const allFields: DiffFieldKey[] = [
    "packageId",
    "kind",
    "offset",
    "bit",
    "defaultValue",
    "name",
    "system",
    "car",
    "port",
    "projectCode",
    "description",
    "note",
  ];
  const breakingSet = new Set<DiffFieldKey>(PROTOCOL_DIFF_FIELDS);

  let addedCount = 0;
  let removedCount = 0;
  let modifiedCount = 0;
  let breakingModifiedCount = 0;
  let metadataOnlyCount = 0;
  let unchangedCount = 0;
  const rows: SignalDiffRow[] = [];

  for (const vid of orderedVids) {
    const a = baseMap.get(vid);
    const b = targetMap.get(vid);
    const referencing = caseUsage.get(vid) ?? [];
    const affectedNames = referencing.map((r) => r.caseName);

    if (!a && b) {
      addedCount++;
      rows.push({
        vid,
        status: "added",
        breaking: false,
        after: b,
        changes: [],
        affectedCases: [],
      });
      continue;
    }
    if (a && !b) {
      removedCount++;
      for (const ref of referencing) {
        ensureCaseImpact(ref.caseId, ref.caseName).removedVids.push(vid);
      }
      rows.push({
        vid,
        status: "removed",
        breaking: true,
        before: a,
        changes: [],
        affectedCases: affectedNames,
      });
      continue;
    }
    if (a && b) {
      const changes: FieldChange[] = [];
      for (const f of allFields) {
        if ((f === "offset" || f === "bit") && !compareOffsets) continue;
        // If only one table mapped packageId or projectCode and the other left all empty, still show exact difference.
        const beforeVal = fieldText(a, f, compareOffsets);
        const afterVal = fieldText(b, f, compareOffsets);
        if (beforeVal !== afterVal) {
          changes.push({
            field: f,
            before: beforeVal,
            after: afterVal,
            breaking: breakingSet.has(f),
          });
        }
      }
      if (!changes.length) {
        unchangedCount++;
        rows.push({
          vid,
          status: "unchanged",
          breaking: false,
          before: a,
          after: b,
          changes: [],
          affectedCases: affectedNames,
        });
      } else {
        modifiedCount++;
        const breaking = changes.some((c) => c.breaking);
        if (breaking) breakingModifiedCount++;
        else metadataOnlyCount++;
        for (const ref of referencing) {
          const summary = ensureCaseImpact(ref.caseId, ref.caseName);
          if (breaking) summary.breakingVids.push(vid);
          else summary.metadataVids.push(vid);
        }
        rows.push({
          vid,
          status: "modified",
          breaking,
          before: a,
          after: b,
          changes,
          affectedCases: affectedNames,
        });
      }
    }
  }

  // Sort changed rows so breaking / removed / modified / added are deterministic while preserving source order within groups when filtered.
  return {
    baseLabel,
    targetLabel,
    baseCount: baseMap.size,
    targetCount: targetMap.size,
    addedCount,
    removedCount,
    modifiedCount,
    breakingModifiedCount,
    metadataOnlyCount,
    unchangedCount,
    rows,
    affectedCases: [...caseImpacts.values()].filter(
      (c) =>
        c.removedVids.length > 0 ||
        c.breakingVids.length > 0 ||
        c.metadataVids.length > 0,
    ),
  };
}

const canonicalKindMap: Record<string, string> = {
  BOOLEAN1: "BOOLEAN1",
  BOOL: "BOOLEAN1",
  BOOLEAN: "BOOLEAN1",
  BIT: "BOOLEAN1",
  布尔: "BOOLEAN1",
  UNSIGNED8: "UNSIGNED8",
  UINT8: "UNSIGNED8",
  U8: "UNSIGNED8",
  BYTE: "UNSIGNED8",
  UNSIGNED16: "UNSIGNED16",
  UINT16: "UNSIGNED16",
  U16: "UNSIGNED16",
  UINT: "UNSIGNED16",
  WORD: "UNSIGNED16",
  UNSIGNED32: "UNSIGNED32",
  UINT32: "UNSIGNED32",
  U32: "UNSIGNED32",
  UDINT: "UNSIGNED32",
  DWORD: "UNSIGNED32",
  UNSIGNED64: "UNSIGNED64",
  UINT64: "UNSIGNED64",
  U64: "UNSIGNED64",
  ULINT: "UNSIGNED64",
  INTEGER8: "INTEGER8",
  INT8: "INTEGER8",
  I8: "INTEGER8",
  SINT: "INTEGER8",
  INTEGER16: "INTEGER16",
  INT16: "INTEGER16",
  I16: "INTEGER16",
  INT: "INTEGER16",
  INTEGER32: "INTEGER32",
  INT32: "INTEGER32",
  I32: "INTEGER32",
  DINT: "INTEGER32",
  INTEGER64: "INTEGER64",
  INT64: "INTEGER64",
  I64: "INTEGER64",
  LINT: "INTEGER64",
  REAL32: "REAL32",
  REAL: "REAL32",
  FLOAT: "REAL32",
  FLOAT32: "REAL32",
  F32: "REAL32",
  REAL64: "REAL64",
  LREAL: "REAL64",
  DOUBLE: "REAL64",
  FLOAT64: "REAL64",
  F64: "REAL64",
};

function normalizeDefaultForDiff(raw: string, kind: string): string {
  const trimmed = raw.trim();
  if (
    !trimmed ||
    /^(?:spare|reserved|null|none|n\/a|na|\/|-|--|tbd|无|空|预留|备用|待定)$/i.test(
      trimmed,
    )
  ) {
    return "0";
  }
  if (/^true$/i.test(trimmed)) return "1";
  if (/^false$/i.test(trimmed)) return "0";
  if (kind === "BOOLEAN1") {
    return /^(?:1|1\.0|0x1)$/i.test(trimmed) ? "1" : "0";
  }
  if (/^0x[\da-f]+$/i.test(trimmed)) {
    try {
      return BigInt(trimmed).toString();
    } catch {
      return "0";
    }
  }
  if (kind === "STRING") return trimmed;
  if (
    /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(trimmed) ||
    /^v?\d+(?:\.\d+){1,7}$/i.test(trimmed)
  ) {
    return trimmed;
  }
  return "0";
}

function cellText(val: ExcelJS.CellValue): string {
  if (val == null) return "";
  if (typeof val === "object") {
    if ("result" in val && val.result != null) return String(val.result).trim();
    if ("text" in val && typeof val.text === "string") return val.text.trim();
    if ("richText" in val && Array.isArray(val.richText)) {
      return val.richText
        .map((r) => r.text)
        .join("")
        .trim();
    }
  }
  return String(val).trim();
}

export async function inspectWorkbookInBrowser(buffer: ArrayBuffer) {
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(buffer);
  return book.worksheets.slice(0, 100).map((ws) => {
    const rows = Math.min(ws.rowCount, 100000);
    const columns = Math.min(ws.columnCount, 256);
    const preview: string[][] = [];
    const maxPreview = Math.min(rows, 30);
    for (let r = 1; r <= maxPreview; r++) {
      const row = ws.getRow(r);
      const cells: string[] = [];
      for (let c = 1; c <= columns; c++) {
        cells.push(cellText(row.getCell(c).value));
      }
      preview.push(cells);
    }
    return { name: ws.name, rows, columns, preview };
  });
}

export async function parseWorkbookInBrowser(
  buffer: ArrayBuffer,
  options: {
    sheet: string;
    headerRow: number;
    columns: Partial<Record<string, number>>;
  },
): Promise<{ signals: DiffSignal[]; warnings: number }> {
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(buffer);
  const ws = book.getWorksheet(options.sheet);
  if (!ws) throw new Error(`未找到工作表：${options.sheet}`);
  if (options.columns.id == null) throw new Error("请映射信号 VID 列。");
  const seen = new Set<string>();
  const signals: DiffSignal[] = [];
  let warnings = 0;
  const get = (row: ExcelJS.Row, key: string) => {
    const col = options.columns[key];
    return col == null ? "" : cellText(row.getCell(col + 1).value);
  };
  const maxRow = Math.min(ws.rowCount, 100000);
  for (let r = options.headerRow + 1; r <= maxRow; r++) {
    const row = ws.getRow(r);
    const id = get(row, "id");
    const rawKind = get(row, "kind");
    const rawOffset = get(row, "offset");
    if (!id && !rawKind && !rawOffset) continue;
    if (!id) continue;
    if (seen.has(id)) {
      warnings++;
      continue;
    }
    seen.add(id);
    const normalizedKey = rawKind.toUpperCase().replace(/[\s_-]/g, "");
    const kind = canonicalKindMap[normalizedKey] ?? "STRING";
    const parsedOffset = Number(rawOffset);
    const offset =
      rawOffset !== "" && Number.isFinite(parsedOffset) && parsedOffset >= 0
        ? Math.trunc(parsedOffset)
        : 0;
    const rawBit = get(row, "bit");
    const parsedBit = Number(rawBit);
    const bit =
      kind === "BOOLEAN1" &&
      rawBit !== "" &&
      Number.isInteger(parsedBit) &&
      parsedBit >= 0 &&
      parsedBit <= 7
        ? parsedBit
        : 0;
    signals.push({
      id,
      row: r,
      name: get(row, "name") || id,
      kind,
      packageId: get(row, "package"),
      offset,
      bit,
      defaultValue: normalizeDefaultForDiff(get(row, "default"), kind),
      system: get(row, "system"),
      car: get(row, "car"),
      port: get(row, "port"),
      projectCode: get(row, "project"),
      description: get(row, "description"),
      note: get(row, "note"),
      hasOffset: options.columns.offset != null,
    });
    if (signals.length >= 30000) break;
  }
  return { signals, warnings };
}

function styleHeader(
  sheet: ExcelJS.Worksheet,
  headers: string[],
  widths: number[],
) {
  sheet.columns = widths.map((width) => ({ width }));
  const row = sheet.addRow(headers);
  row.font = { bold: true, color: { argb: "FFFFFFFF" } };
  row.fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FF2B5FD0" },
  };
}

export async function diffReportWorkbook(
  result: SignalTableDiffResult,
): Promise<Uint8Array> {
  const book = new ExcelJS.Workbook();

  const summary = book.addWorksheet("对比概览", {
    views: [{ state: "frozen", ySplit: 1 }],
  });
  styleHeader(summary, ["指标", "数值 / 说明"], [28, 56]);
  for (const item of [
    ["基准表（旧版）", result.baseLabel],
    ["目标表（新版）", result.targetLabel],
    ["基准表信号总数", result.baseCount],
    ["目标表信号总数", result.targetCount],
    ["新增信号数", result.addedCount],
    ["删除信号数", result.removedCount],
    ["变更信号总数", result.modifiedCount],
    [
      "其中：协议关键变更（偏移/类型/包ID/默认值）",
      result.breakingModifiedCount,
    ],
    ["其中：仅描述/元数据变更", result.metadataOnlyCount],
    ["未变化信号数", result.unchangedCount],
    ["受影响的当前项目发送用例数", result.affectedCases.length],
  ]) {
    summary.addRow(item);
  }

  const changed = book.addWorksheet("变更明细", {
    views: [{ state: "frozen", ySplit: 1 }],
  });
  const changeHeaders = [
    "VID",
    "变更级别",
    "信号名称（旧 → 新）",
    "子系统",
    "变更字段",
    "包 ID（旧 → 新）",
    "数据类型（旧 → 新）",
    "字节偏移（旧 → 新）",
    "位偏移（旧 → 新）",
    "默认值（旧 → 新）",
    "影响发送用例",
  ];
  styleHeader(
    changed,
    changeHeaders,
    [18, 16, 30, 16, 28, 16, 22, 18, 16, 22, 30],
  );
  const pair = (a?: string | number, b?: string | number) =>
    String(a ?? "") === String(b ?? "")
      ? String(b ?? "")
      : `${a ?? "—"} → ${b ?? "—"}`;
  for (const row of result.rows) {
    if (row.status !== "modified" || !row.before || !row.after) continue;
    changed.addRow([
      row.vid,
      row.breaking ? "关键协议变更" : "描述/元数据变更",
      pair(row.before.name, row.after.name),
      pair(row.before.system, row.after.system),
      row.changes.map((c) => DIFF_FIELD_LABELS[c.field]).join("、"),
      pair(row.before.packageId, row.after.packageId),
      pair(row.before.kind, row.after.kind),
      pair(row.before.offset, row.after.offset),
      pair(row.before.bit, row.after.bit),
      pair(row.before.defaultValue, row.after.defaultValue),
      row.affectedCases.join("、"),
    ]);
  }
  if (changed.rowCount > 1) {
    changed.autoFilter = {
      from: { row: 1, column: 1 },
      to: { row: changed.rowCount, column: changeHeaders.length },
    };
  }

  for (const [sheetName, status, pick] of [
    ["新增信号", "added", (r: SignalDiffRow) => r.after] as const,
    ["删除信号", "removed", (r: SignalDiffRow) => r.before] as const,
  ]) {
    const sheet = book.addWorksheet(sheetName, {
      views: [{ state: "frozen", ySplit: 1 }],
    });
    const headers = [
      "VID",
      "信号名称",
      "子系统",
      "包 ID",
      "数据类型",
      "字节偏移",
      "位偏移",
      "默认值",
      "信号描述",
      "影响发送用例",
    ];
    styleHeader(sheet, headers, [18, 28, 16, 10, 16, 12, 10, 18, 36, 28]);
    for (const row of result.rows) {
      if (row.status !== status) continue;
      const sig = pick(row);
      if (!sig) continue;
      sheet.addRow([
        row.vid,
        sig.name,
        sig.system,
        sig.packageId,
        sig.kind,
        sig.offset,
        sig.bit,
        sig.defaultValue,
        sig.description,
        row.affectedCases.join("、"),
      ]);
    }
    if (sheet.rowCount > 1) {
      sheet.autoFilter = {
        from: { row: 1, column: 1 },
        to: { row: sheet.rowCount, column: headers.length },
      };
    }
  }

  if (result.affectedCases.length > 0) {
    const impact = book.addWorksheet("受影响发送用例", {
      views: [{ state: "frozen", ySplit: 1 }],
    });
    styleHeader(
      impact,
      ["发送用例", "已删除 VID", "协议关键变更 VID", "仅描述变更 VID"],
      [28, 36, 40, 36],
    );
    for (const item of result.affectedCases) {
      impact.addRow([
        item.caseName,
        item.removedVids.join(", "),
        item.breakingVids.join(", "),
        item.metadataVids.join(", "),
      ]);
    }
  }

  return new Uint8Array(await book.xlsx.writeBuffer());
}
