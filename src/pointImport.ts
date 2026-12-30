import { templateMode, field } from "./types";
import type { Workspace, Template } from "./types";
import type { PointTable } from "./pointTables";
import type { CaseSignal, Project, SendCase } from "./projectModel";
import { remapScenario } from "./simulation";
export type SheetPreview = {
  name: string;
  rows: number;
  columns: number;
  preview: string[][];
};
export const columnLabels = {
  id: "信号 VID / ID *",
  name: "信号名称",
  kind: "数据类型 *",
  offset: "字节偏移 *",
  bit: "位偏移",
  default: "默认值",
  system: "子系统",
  car: "车厢",
  port: "端口",
  description: "信号描述",
  note: "注释",
  project: "项目号",
  package: "包 ID *",
};
export type ColumnKey = keyof typeof columnLabels;
export const requiredColumns: ColumnKey[] = ["id", "kind", "offset", "package"];
export function excelColumnName(index: number): string {
  let name = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26))
    name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name;
}
const aliases: Record<ColumnKey, string[]> = {
  id: ["vid", "信号id", "信号vid", "id"],
  name: ["信号名称", "名称", "name", "name_cn"],
  kind: ["数据类型", "datatype", "data_type", "type"],
  offset: ["字节偏移", "byte_offset", "byteoffset", "offset"],
  bit: ["位偏移", "比特偏移", "bit_offset", "bitoffset"],
  default: ["默认值", "default", "default_value", "defaultvalue"],
  system: ["子系统名称", "子系统", "system", "sub_system_name"],
  car: ["信号车厢", "车厢", "car", "car_location"],
  port: ["端口号", "端口", "port", "port_name"],
  description: ["信号描述", "描述", "description"],
  note: ["注释", "备注", "note", "remark"],
  project: ["项目号", "项目编号", "project", "project_asc_code"],
  package: ["包id", "数据包id", "包编号", "package_id", "packageid"],
};
const normalized = (s: string) => s.toLowerCase().replace(/[\s_\-]/g, "");
export function mapColumns(
  headers: string[],
): Partial<Record<ColumnKey, number>> {
  const result: Partial<Record<ColumnKey, number>> = {};
  for (const key of Object.keys(aliases) as ColumnKey[]) {
    const index = headers.findIndex((h) =>
      aliases[key].some((a) => normalized(a) === normalized(h)),
    );
    if (index >= 0) result[key] = index;
  }
  return result;
}
export function chooseHeader(sheets: SheetPreview[]) {
  let best = { sheet: sheets[0]?.name ?? "", row: 1, score: -1 };
  for (const sheet of sheets)
    for (const [i, row] of sheet.preview.entries()) {
      const mapping = mapColumns(row);
      const score =
        requiredColumns.filter((k) => k in mapping).length * 10 +
        Object.keys(mapping).length;
      if (score > best.score) best = { sheet: sheet.name, row: i + 1, score };
    }
  return best;
}
export type PointImportReport = {
  signals: PointTable["signals"];
  defaultPayloadHex: string;
  payloadLength: number;
  warnings: string[];
  warningCount: number;
  bitOffsetWarnings?: BitOffsetWarning[];
  errors: string[];
  errorCount: number;
  skippedRows: number;
  locationConflicts: LocationConflict[];
  defaultValueConflicts?: LocationConflict[];
};
export type LocationConflict = {
  byteOnly?: boolean;
  packageId: string;
  byteOffset: number;
  bitOffset: number;
  signals: {
    row: number;
    vid: string;
    name: string;
    kind: string;
    defaultValue: string;
    rawBitOffset?: string;
    packageId?: string;
  }[];
};
export function migratePointCases(
  cases: SendCase[],
  old: CaseSignal[],
  table: PointTable,
) {
  const previous = new Map(old.map((s) => [s.key, s]));
  const next = new Map(table.signals.map((s) => [s.id, s]));
  let retained = 0,
    removed = 0;
  const migrated = cases.map((item) => {
    const keys = new Map<string, string>();
    const signals: SendCase["signals"] = {},
      generators: NonNullable<SendCase["generators"]> = {};
    for (const [key, value] of Object.entries(item.signals)) {
      const before = previous.get(key),
        after = before?.pma && next.get(before.pma.id);
      if (after && before?.kind === after.kind) {
        const target = `point:${after.id}`;
        keys.set(key, target);
        signals[target] = value;
        if (item.generators?.[key]) generators[target] = item.generators[key];
        retained++;
      } else removed++;
    }
    return {
      ...item,
      signals,
      generators,
      ...(item.scenario
        ? { scenario: remapScenario(item.scenario, keys) }
        : {}),
    };
  });
  return { cases: migrated, retained, removed };
}
export function applyPointTable(
  ws: Workspace,
  project: Project,
  template: Template,
  table: PointTable,
  old: CaseSignal[],
) {
  if (templateMode(template) !== "excel")
    throw new Error("空模板不支持导入Excel信号表，请创建Excel信号表模板项目。");
  const fields = structuredClone(template.fields);
  if (!table.source.fullTable) {
    let payload = fields.find((f) => f.id === table.source.fieldId);
    if (payload && payload.kind !== "hex")
      throw new Error("请选择顶层 HEX 载荷字段。");
    if (!payload) {
      payload = { ...field("全量载荷", "hex"), id: table.source.fieldId };
      const tail = fields.findIndex(
        (f) => f.id === "crc" || f.id === "tail" || f.kind.startsWith("crc"),
      );
      fields.splice(tail < 0 ? fields.length : tail, 0, payload);
    }
    Object.assign(payload, {
      value: table.defaultPayloadHex,
      enabled: true,
      size: null,
      repeat: "1",
      condition: null,
    });
  }
  const migration = migratePointCases(project.cases, old, table);
  return {
    ...ws,
    templates: ws.templates.map((t) =>
      t.id === template.id
        ? {
            ...template,
            profile: "excel-points-v1",
            signalTable: table.source,
            fields,
          }
        : t,
    ),
    projects: ws.projects?.map((p) =>
      p.id === project.id
        ? { ...p, configured: false, cases: migration.cases }
        : p,
    ),
  };
}

// Point rows describe fixed wire locations. Removing rows never compacts payload bytes.
export function removePointSignals(
  ws: Workspace,
  project: Project,
  template: Template,
  table: PointTable,
  ids: readonly string[],
) {
  if (
    project.templateId !== template.id ||
    template.signalTable?.id !== table.source.id
  )
    throw new Error("点表已更新，请重新选择需要删除的信号。");
  if (
    ws.projects?.some(
      (p) => p.id !== project.id && p.templateId === template.id,
    )
  )
    throw new Error(
      "报文构造仍被其他项目共用，请先复制报文构造并绑定当前项目后删除。",
    );
  const selected = new Set(ids),
    known = new Set(table.signals.map((s) => s.id));
  if (!selected.size || [...selected].some((id) => !known.has(id)))
    throw new Error("请选择当前点表中需要删除的信号。");
  const remaining = table.signals.filter((s) => !selected.has(s.id));
  const nextTable: PointTable | undefined = remaining.length
    ? {
        ...table,
        source: {
          ...table.source,
          id: crypto.randomUUID(),
          signalCount: remaining.length,
        },
        signals: remaining,
      }
    : undefined;
  const keys = new Set([...selected].map((id) => `point:${id}`));
  let removedOverrides = 0;
  const cases = project.cases.map((item) => {
    const signals = { ...item.signals },
      generators = { ...item.generators };
    for (const key of keys) {
      if (Object.hasOwn(signals, key)) removedOverrides++;
      delete signals[key];
      delete generators[key];
    }
    return {
      ...item,
      signals,
      ...(item.generators ? { generators } : {}),
      ...(item.scenario
        ? {
            scenario: remapScenario(
              item.scenario,
              new Map(Object.keys(signals).map((key) => [key, key])),
            ),
          }
        : {}),
    };
  });
  const workspace: Workspace = {
    ...ws,
    templates: ws.templates.map((t) =>
      t.id === template.id
        ? {
            ...template,
            signalTable: nextTable?.source,
            profile: nextTable ? template.profile : undefined,
          }
        : t,
    ),
    projects: ws.projects?.map((p) =>
      p.id === project.id ? { ...p, cases, configured: false } : p,
    ),
  };
  return {
    workspace,
    table: nextTable,
    removed: selected.size,
    removedOverrides,
  };
}

export type BitOffsetWarning = {
  row: number;
  vid: string;
  name: string;
  kind: string;
  packageId: string;
  byteOffset: number;
  bitOffset: number;
};
