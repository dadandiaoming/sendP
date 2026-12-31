import type { Pma8tSignal } from "./pma8tSignals";
export type PointTableSource = {
  id: string;
  name: string;
  fieldId: string;
  baseOffset: number;
  endian: "be" | "le";
  payloadLength: number;
  signalCount: number;
  sourceFile: string;
  sheet: string;
  fullTable?: boolean;
  projectCode?: string;
};
export type PointTable = {
  source: PointTableSource;
  signals: Pma8tSignal[];
  defaultPayloadHex: string;
};
const kinds = [
  "BOOLEAN1",
  "UNSIGNED8",
  "UNSIGNED16",
  "UNSIGNED32",
  "UNSIGNED64",
  "INTEGER8",
  "INTEGER16",
  "INTEGER32",
  "INTEGER64",
  "REAL32",
  "REAL64",
];
export function validatePointSource(v: unknown): asserts v is PointTableSource {
  const s = v as PointTableSource;
  if (
    !s ||
    typeof s !== "object" ||
    !["id", "name", "fieldId", "sourceFile", "sheet"].every(
      (k) => typeof (s as unknown as Record<string, unknown>)[k] === "string",
    ) ||
    !s.id ||
    !s.fieldId ||
    !["be", "le"].includes(s.endian) ||
    ![s.baseOffset, s.payloadLength, s.signalCount].every(
      Number.isSafeInteger,
    ) ||
    s.baseOffset < 0 ||
    s.baseOffset > 1048576 ||
    s.payloadLength < 1 ||
    s.payloadLength > 1048576 ||
    s.signalCount < 1 ||
    s.signalCount > 30000 ||
    (s.fullTable !== undefined && typeof s.fullTable !== "boolean") ||
    (s.projectCode !== undefined &&
      (typeof s.projectCode !== "string" || s.projectCode.length > 64))
  )
    throw new Error("Excel点表来源配置无效。");
}
export function validatePointTable(v: unknown): asserts v is PointTable {
  const t = v as PointTable;
  validatePointSource(t?.source);
  if (
    !Array.isArray(t.signals) ||
    t.signals.length !== t.source.signalCount ||
    typeof t.defaultPayloadHex !== "string" ||
    t.defaultPayloadHex.length > 3145728
  )
    throw new Error("点表数据不完整。");
  const hex = t.defaultPayloadHex.replace(/\s/g, "");
  if (!/^[\da-f]+$/i.test(hex) || hex.length !== t.source.payloadLength * 2)
    throw new Error("点表默认载荷长度无效。");
  const ids = new Set<string>();
  const rows = new Set<number>();
  const fullTable = !!t.source.fullTable;
  for (const s of t.signals) {
    const allowedKind =
      kinds.includes(s?.kind) || (fullTable && s?.kind === "STRING");
    const width =
      s?.kind === "BOOLEAN1" || s?.kind === "STRING"
        ? 1
        : Number(s?.kind?.match(/\d+/)?.[0]) / 8;
    if (
      !s ||
      typeof s.id !== "string" ||
      !s.id ||
      s.id.length > 128 ||
      ids.has(s.id) ||
      !allowedKind ||
      ![s.row, s.offset, s.bit].every(Number.isSafeInteger) ||
      s.row < 1 ||
      rows.has(s.row) ||
      (fullTable
        ? s.offset < 0 || s.offset > 1048576
        : s.offset < t.source.baseOffset ||
          s.offset - t.source.baseOffset + width > t.source.payloadLength) ||
      s.bit < 0 ||
      s.bit > 7 ||
      (s.kind !== "BOOLEAN1" && s.bit !== 0) ||
      (s.defaultValue !== undefined &&
        (typeof s.defaultValue !== "string" || s.defaultValue.length > 1024)) ||
      !["name", "description", "note", "system", "car", "port"].every(
        (k) => typeof (s as unknown as Record<string, unknown>)[k] === "string",
      )
    )
      throw new Error(`点表信号无效或重复：${s?.id ?? "未知"}`);
    ids.add(s.id);
    rows.add(s.row);
  }
}
export function contextualSignals(table: PointTable): Pma8tSignal[] {
  return table.signals.map((s) => ({
    ...s,
    baseOffset: table.source.baseOffset,
    endian: table.source.endian,
    payloadFieldId: table.source.fieldId,
  }));
}
const cache = new Map<string, PointTable>();
let connection: Promise<IDBDatabase> | undefined;
function database() {
  if (!connection)
    connection = new Promise<IDBDatabase>((resolve, reject) => {
      if (typeof indexedDB === "undefined") {
        reject(new Error("当前环境不支持点表本地数据库。"));
        return;
      }
      const request = indexedDB.open("sendp-point-tables", 1);
      request.onupgradeneeded = () =>
        request.result.createObjectStore("tables", { keyPath: "source.id" });
      request.onsuccess = () => resolve(request.result);
      request.onerror = () =>
        reject(request.error ?? new Error("点表数据库无法打开"));
      request.onblocked = () =>
        reject(new Error("点表数据库被其他窗口占用，请关闭旧窗口后重试。"));
    }).catch((e) => {
      connection = undefined;
      throw e;
    });
  return connection;
}
export async function putPointTables(tables: PointTable[]) {
  tables.forEach(validatePointTable);
  if (!tables.length) return;
  const db = await database();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction("tables", "readwrite");
    for (const table of tables) tx.objectStore("tables").put(table);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("点表保存失败"));
    tx.onabort = () => reject(tx.error ?? new Error("点表保存已取消"));
  });
  tables.forEach((t) => cache.set(t.source.id, t));
}
export async function getPointTable(id: string): Promise<PointTable> {
  if (cache.has(id)) return cache.get(id)!;
  const db = await database();
  const t = await new Promise<unknown>((resolve, reject) => {
    const r = db.transaction("tables").objectStore("tables").get(id);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  if (!t)
    throw new Error(
      "该项目的Excel点表不存在，请重新导入点表或导入包含点表的完整工作区。",
    );
  validatePointTable(t);
  cache.set(id, t);
  return t;
}
export async function bundlePointTables<T>(data: T): Promise<T> {
  if (!data || typeof data !== "object") return data;
  const root = data as {
    templates?: {
      signalTable?: PointTableSource;
    }[];
    signalTable?: PointTableSource;
  };
  const sources = (root.templates ?? [root]).flatMap((t) =>
    t.signalTable ? [t.signalTable] : [],
  );
  if (!sources.length) return data;
  const ids = [...new Set(sources.map((s) => s.id))];
  const tables = await Promise.all(ids.map(getPointTable));
  return { ...data, pointTables: tables };
}
// Load a complete workspace snapshot from disk, keeping the stored point-table IDs stable so
// the desktop app and the MCP server always refer to the same point table.
export async function hydratePointTablesInPlace(
  data: unknown,
): Promise<unknown> {
  if (!data || typeof data !== "object") return data;
  const input = data as {
    pointTables?: unknown;
    templates?: {
      signalTable?: PointTableSource;
    }[];
    signalTable?: PointTableSource;
  };
  const copy = structuredClone(input);
  const templates = copy.templates ?? [copy];
  const sources = templates.flatMap((t) =>
    t.signalTable ? [t.signalTable] : [],
  );
  if (!sources.length) {
    delete copy.pointTables;
    return copy;
  }
  const stored = input.pointTables;
  if (stored !== undefined && (!Array.isArray(stored) || stored.length > 100))
    throw new Error("点表数据格式无效。");
  const tables = stored as PointTable[] | undefined;
  tables?.forEach(validatePointTable);
  await putPointTables(tables ?? []);
  for (const source of sources) {
    validatePointSource(source);
    const table = tables?.find((t) => t.source.id === source.id);
    if (!table) continue;
    if (
      table.source.fieldId !== source.fieldId ||
      table.source.baseOffset !== source.baseOffset ||
      table.source.payloadLength !== source.payloadLength ||
      table.source.endian !== source.endian ||
      table.source.signalCount !== source.signalCount ||
      Boolean(table.source.fullTable) !== Boolean(source.fullTable)
    )
      throw new Error("点表来源与模板引用不一致。");
  }
  delete copy.pointTables;
  return copy;
}
export async function hydratePointTables(data: unknown): Promise<unknown> {
  if (!data || typeof data !== "object") return data;
  const input = data as {
    pointTables?: unknown;
    templates?: {
      signalTable?: PointTableSource;
    }[];
    signalTable?: PointTableSource;
  };
  const copy = structuredClone(input);
  const templates = copy.templates ?? [copy];
  const sources = templates.flatMap((t) =>
    t.signalTable ? [t.signalTable] : [],
  );
  if (!sources.length) {
    delete copy.pointTables;
    return copy;
  }
  const stored = input.pointTables;
  if (stored !== undefined && (!Array.isArray(stored) || stored.length > 100))
    throw new Error("点表导入格式无效。");
  const tables = stored as PointTable[] | undefined;
  tables?.forEach(validatePointTable);
  const remap = new Map<string, PointTable>();
  for (const source of sources) {
    validatePointSource(source);
    if (remap.has(source.id)) continue;
    const table =
      tables?.find((t) => t.source.id === source.id) ??
      (await getPointTable(source.id));
    if (
      table.source.fieldId !== source.fieldId ||
      table.source.baseOffset !== source.baseOffset ||
      table.source.payloadLength !== source.payloadLength ||
      table.source.endian !== source.endian ||
      table.source.signalCount !== source.signalCount ||
      Boolean(table.source.fullTable) !== Boolean(source.fullTable)
    )
      throw new Error("点表来源与模板引用不一致。");
    remap.set(source.id, {
      ...table,
      source: { ...table.source, id: crypto.randomUUID() },
    });
  }
  await putPointTables([...remap.values()]);
  for (const template of templates)
    if (template.signalTable)
      template.signalTable = { ...remap.get(template.signalTable.id)!.source };
  delete copy.pointTables;
  return copy;
}
