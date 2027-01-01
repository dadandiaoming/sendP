import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import { chooseHeader, mapColumns } from "./pointImport";
import {
  diffReportWorkbook,
  diffSignalTables,
  inspectWorkbookInBrowser,
  parseWorkbookInBrowser,
} from "./signalTableDiff";
import type { DiffSignal } from "./signalTableDiff";
import type { SendCase } from "./projectModel";
import type { Pma8tSignal } from "./pma8tSignals";

function makeSignal(
  id: string,
  overrides: Partial<DiffSignal> = {},
): DiffSignal {
  return {
    id,
    row: 2,
    name: id,
    kind: "UNSIGNED16",
    packageId: "1",
    offset: 40,
    bit: 0,
    defaultValue: "0",
    system: "TCMS",
    car: "Mp1",
    port: "0x100",
    projectCode: "A8S",
    description: "原始描述",
    note: "",
    hasOffset: true,
    ...overrides,
  };
}

describe("signalTableDiff", () => {
  it("classifies added, removed, protocol-breaking, metadata-only, and unchanged VIDs and detects impacted cases", () => {
    const base: DiffSignal[] = [
      makeSignal("VID_SAME"),
      makeSignal("VID_REMOVED", { offset: 42 }),
      makeSignal("VID_BREAKING", { offset: 44, kind: "UNSIGNED16" }),
      makeSignal("VID_META", { offset: 48, description: "旧描述" }),
    ];
    const target: DiffSignal[] = [
      makeSignal("VID_SAME"),
      makeSignal("VID_BREAKING", {
        offset: 50,
        kind: "UNSIGNED32",
        defaultValue: "100",
      }),
      makeSignal("VID_META", {
        offset: 48,
        description: "新描述（量程修订）",
        system: "BCU",
      }),
      makeSignal("VID_ADDED", { offset: 60, kind: "BOOLEAN1", bit: 3 }),
    ];

    const projectSignals: Pma8tSignal[] = [
      {
        row: 10,
        id: "VID_BREAKING",
        name: "VID_BREAKING",
        kind: "UNSIGNED16",
        offset: 44,
        bit: 0,
        system: "TCMS",
        car: "Mp1",
        port: "0x100",
        description: "",
        note: "",
      },
    ];

    const cases: SendCase[] = [
      {
        id: "case-1",
        name: "牵引正常心跳",
        connectionId: "conn-1",
        connectionIds: ["conn-1"],
        intervalMs: 500,
        count: 10,
        signals: {
          "point:VID_REMOVED": "1",
          "pma:10": "25",
        },
      },
      {
        id: "case-2",
        name: "制动监控上报",
        connectionId: "conn-1",
        connectionIds: ["conn-1"],
        intervalMs: 200,
        count: 5,
        signals: {
          "point:VID_META": "2",
          "point:VID_SAME": "0",
        },
      },
    ];

    const result = diffSignalTables({
      baseLabel: "v1.0.xlsx",
      targetLabel: "v1.1.xlsx",
      base,
      target,
      cases,
      projectSignals,
    });

    expect(result.baseCount).toBe(4);
    expect(result.targetCount).toBe(4);
    expect(result.addedCount).toBe(1);
    expect(result.removedCount).toBe(1);
    expect(result.modifiedCount).toBe(2);
    expect(result.breakingModifiedCount).toBe(1);
    expect(result.metadataOnlyCount).toBe(1);
    expect(result.unchangedCount).toBe(1);

    const breakingRow = result.rows.find((r) => r.vid === "VID_BREAKING");
    expect(breakingRow?.status).toBe("modified");
    expect(breakingRow?.breaking).toBe(true);
    expect(breakingRow?.changes.map((c) => c.field)).toEqual([
      "kind",
      "offset",
      "defaultValue",
    ]);
    expect(breakingRow?.affectedCases).toEqual(["牵引正常心跳"]);

    const metaRow = result.rows.find((r) => r.vid === "VID_META");
    expect(metaRow?.status).toBe("modified");
    expect(metaRow?.breaking).toBe(false);
    expect(metaRow?.changes.map((c) => c.field)).toEqual([
      "system",
      "description",
    ]);

    expect(result.affectedCases).toEqual([
      {
        caseId: "case-1",
        caseName: "牵引正常心跳",
        removedVids: ["VID_REMOVED"],
        breakingVids: ["VID_BREAKING"],
        metadataVids: [],
      },
      {
        caseId: "case-2",
        caseName: "制动监控上报",
        removedVids: [],
        breakingVids: [],
        metadataVids: ["VID_META"],
      },
    ]);
  });

  it("parses Excel workbooks in browser fallback mode and exports a multi-sheet diff report", async () => {
    const buildWorkbookBuffer = async (
      rows: (string | number)[][],
    ): Promise<ArrayBuffer> => {
      const book = new ExcelJS.Workbook();
      const ws = book.addWorksheet("全量表");
      ws.addRow([
        "项目号",
        "包ID",
        "信号ID",
        "信号名称",
        "数据类型",
        "字节偏移",
        "位偏移",
        "默认值",
        "系统",
        "信号描述",
      ]);
      for (const r of rows) ws.addRow(r);
      const out = await book.xlsx.writeBuffer();
      const u8 = new Uint8Array(out);
      return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
    };

    const bufA = await buildWorkbookBuffer([
      ["A8S", "1", "S001", "速度", "UINT16", 36, 0, "0", "TCMS", "列车速度"],
      ["A8S", "1", "S002", "门关好", "BOOL", 38, 2, "true", "EDCU", "车门状态"],
    ]);
    const bufB = await buildWorkbookBuffer([
      ["A8S", "1", "S001", "速度", "UINT16", 40, 0, "0", "TCMS", "列车速度"],
      [
        "A8S",
        "2",
        "S003",
        "故障码",
        "UINT32",
        44,
        0,
        "0x10",
        "BCU",
        "新增故障码",
      ],
    ]);

    const sheetsA = await inspectWorkbookInBrowser(bufA);
    expect(sheetsA).toHaveLength(1);
    const best = chooseHeader(sheetsA);
    const columns = mapColumns(sheetsA[0].preview[best.row - 1] ?? []);

    const parsedA = await parseWorkbookInBrowser(bufA, {
      sheet: sheetsA[0].name,
      headerRow: best.row,
      columns,
    });
    const parsedB = await parseWorkbookInBrowser(bufB, {
      sheet: "全量表",
      headerRow: best.row,
      columns,
    });

    expect(parsedA.signals).toHaveLength(2);
    expect(parsedA.signals[1].defaultValue).toBe("1");
    expect(parsedB.signals[1].defaultValue).toBe("16");

    const diff = diffSignalTables({
      baseLabel: "old.xlsx",
      targetLabel: "new.xlsx",
      base: parsedA.signals,
      target: parsedB.signals,
    });
    expect(diff.addedCount).toBe(1);
    expect(diff.removedCount).toBe(1);
    expect(diff.breakingModifiedCount).toBe(1);

    const reportBytes = await diffReportWorkbook(diff);
    const verifyBook = new ExcelJS.Workbook();
    const reportSlice = reportBytes.buffer.slice(
      reportBytes.byteOffset,
      reportBytes.byteOffset + reportBytes.byteLength,
    ) as ArrayBuffer;
    await verifyBook.xlsx.load(reportSlice);
    expect(verifyBook.worksheets.map((w) => w.name)).toEqual([
      "对比概览",
      "变更明细",
      "新增信号",
      "删除信号",
    ]);
  });
});
