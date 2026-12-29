import ExcelJS from "exceljs";
import type { NifiBatchResult } from "./nifiDecoder";

export async function resultWorkbook(results: NifiBatchResult[]) {
  const book = new ExcelJS.Workbook();
  const headers = [
    "VID",
    "信号名称",
    "来源文件",
    "文件内包序号",
    "帧序列号",
    "包 ID",
    "车号",
    "报文时间",
    "解析值",
    "类型",
    "整包字节偏移",
    "字节数",
    "位偏移（bit）",
    "原始十六进制",
    "解析状态",
  ];
  const widths = [20, 32, 36, 16, 12, 10, 12, 26, 20, 16, 18, 10, 16, 26, 54];
  const capacity = 1048575;
  for (let start = 0; start < results.length; start += capacity) {
    const sheet = book.addWorksheet(
      start ? `解析结果 ${start / capacity + 1}` : "解析结果",
      { views: [{ state: "frozen", ySplit: 1 }] },
    );
    sheet.columns = widths.map((width) => ({ width }));
    const header = sheet.addRow(headers);
    header.font = { bold: true, color: { argb: "FFFFFFFF" } };
    header.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FF344860" },
    };
    const end = Math.min(results.length, start + capacity);
    for (let i = start; i < end; i++) {
      const r = results[i];
      sheet.addRow([
        r.vid,
        r.signal?.name,
        r.fileName,
        r.frameIndex + 1,
        r.frameSerialId,
        r.packageId,
        r.train,
        r.timestamp,
        r.value,
        r.signal?.kind,
        r.offset,
        r.width,
        r.status === "ok" && r.signal?.kind === "BOOLEAN1"
          ? r.signal.bit
          : undefined,
        r.hex,
        r.message,
      ]);
    }
    sheet.autoFilter = {
      from: { row: 1, column: 1 },
      to: { row: sheet.rowCount, column: headers.length },
    };
  }
  return new Uint8Array(await book.xlsx.writeBuffer());
}
