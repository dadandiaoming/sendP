import { expect, it } from "vitest";
import { renderToString } from "react-dom/server";
import SignalImportConflicts from "./SignalImportConflicts";
const conflicts = [
  {
    packageId: "1",
    byteOffset: 35,
    bitOffset: 0,
    signals: [
      {
        row: 2,
        vid: "A",
        name: "信号",
        kind: "UNSIGNED8",
        defaultValue: "bad",
        packageId: "1",
      },
    ],
  },
];
it("shows invalid defaults in a highlighted warning table without claiming that application is blocked", () => {
  const html = renderToString(
    <SignalImportConflicts
      conflicts={conflicts}
      category="default"
      file="input.xlsx"
      sheet="全量表"
    />,
  );
  expect(html).toContain("默认值提示（已按 0 处理，可应用）");
  expect(html).toContain("默认值无效，已置0");
  expect(html).toContain('data-conflict-cell="true"');
  expect(html).toContain("point-default-warnings");
  expect(html).not.toContain("不能应用");
});
it("keeps duplicate definition positions as blocking errors", () => {
  const html = renderToString(
    <SignalImportConflicts
      conflicts={conflicts}
      file="input.xlsx"
      sheet="全量表"
    />,
  );
  expect(html).toContain("位置重复，不能导入");
  expect(html).not.toContain("point-default-warnings");
});
