import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";
import {
  buildCasePayload,
  caseSignals,
  newCase,
  newProject,
} from "./projectModel";
import {
  createPma8tTemplate,
  initialWorkspace,
  validateWorkspace,
  field,
} from "./types";
import {
  generatorLabel,
  validateGenerator,
  generatorTarget,
  isBooleanSignal,
} from "./signalGenerators";
import SignalGeneratorEditor from "./SignalGeneratorEditor";
import type { Pma8tSignal } from "./pma8tSignals";
const meta: Pma8tSignal = {
  id: "VID1",
  row: 1,
  offset: 38,
  bit: 4,
  kind: "BOOLEAN1",
  name: "故障位",
  description: "故障",
  system: "门控",
  car: "1",
  port: "",
  note: "",
};
function fixture() {
  const ws = initialWorkspace();
  const template = createPma8tTemplate();
  template.id = "generator-template";
  ws.templates.push(template);
  const project = newProject(ws);
  project.templateId = template.id;
  ws.projects = [project];
  const item = newCase(project);
  project.cases = [item];
  const signals = caseSignals(template, [meta]);
  item.signals = { "pma:1": "0" };
  return { ws, template, project, item, signals };
}
describe("case signal generators", () => {
  it("restricts boolean constants to literal 0 or 1 and provides a choice control", () => {
    const { template, item, signals } = fixture();
    for (const kind of ["BOOLEAN1", "BOOLEAN", "bool", "BIT"]) {
      expect(isBooleanSignal({ kind })).toBe(true);
      const definitions = [{ ...signals[0], kind }];
      for (const value of ["2", "-1", "true", "0.5", "", "01", "0x1"]) {
        item.signals = { "pma:1": value };
        expect(() => buildCasePayload(template, item, definitions)).toThrow(
          "只能为 0 或 1",
        );
      }
      const html = renderToString(
        <SignalGeneratorEditor
          signal={definitions[0]}
          value="0"
          disabled={false}
          change={() => {}}
        />,
      );
      expect(html).toContain("布尔常量只能为 0 或 1");
      expect(html).not.toContain("<input");
    }
    for (const value of ["0", "1"]) {
      item.signals = { "pma:1": value };
      expect(() => buildCasePayload(template, item, signals)).not.toThrow();
    }
  });
  it("keeps legacy constants and emits typed PMA targets only for dynamic cases", () => {
    const { template, item, signals } = fixture();
    expect(
      buildCasePayload(template, item, signals).packet.generators,
    ).toBeUndefined();
    item.generators = {
      "pma:1": { mode: "function", code: "return index % 2;" },
    };
    const payload = buildCasePayload(template, item, signals);
    expect(payload.packet.generators?.[0]).toMatchObject({
      id: "VID1",
      kind: "bool",
      fieldId: "payload",
      byteOffset: 3,
      bit: 4,
      rule: { mode: "function" },
    });
    expect(payload.packet.generatorOffsetMinutes).toBe(480);
    expect(
      template.fields.find((f) => f.id === "payload")!.value,
    ).not.toBeUndefined();
  });
  it("validates random types, bounds, stale selections and dynamic limits", () => {
    const { template, item, signals } = fixture();
    item.generators = { "pma:1": { mode: "random", min: "0", max: "2" } };
    expect(() => buildCasePayload(template, item, signals)).toThrow("范围");
    item.generators = { "pma:1": { mode: "random", min: "1", max: "0" } };
    expect(() => buildCasePayload(template, item, signals)).toThrow("随机");
    item.generators = { "pma:missing": { mode: "function", code: "1" } };
    expect(() => buildCasePayload(template, item, signals)).toThrow("勾选");
    expect(() => validateGenerator({ mode: "function", code: "" })).toThrow();
    expect(() =>
      validateGenerator({ mode: "function", code: "x".repeat(8193) }),
    ).toThrow();
    expect(() => validateGenerator({ mode: "script", code: "42" })).toThrow();
  });
  it("roundtrips generator source and timezone while accepting old workspace shapes", () => {
    const { ws, item } = fixture();
    item.generators = {
      "pma:1": { mode: "function", code: "fn f() { 1 } f()" },
    };
    item.generatorOffsetMinutes = 0;
    const restored = JSON.parse(JSON.stringify(ws));
    expect(() => validateWorkspace(restored)).not.toThrow();
    expect(restored.projects[0].cases[0].generators).toEqual(item.generators);
    restored.projects[0].cases[0].generatorOffsetMinutes = 1440;
    expect(() => validateWorkspace(restored)).toThrow("时区");
    delete item.generators;
    delete item.generatorOffsetMinutes;
    expect(() => validateWorkspace(ws)).not.toThrow();
  });
  it("builds nested numeric field generators without rewriting static or computed fields", () => {
    const ws = initialWorkspace(),
      t = ws.templates[0],
      p = newProject(ws),
      item = newCase(p);
    const n = { ...field("温度", "i16", "-10"), id: "temperature" };
    t.fields = [{ ...field("组", "group"), children: [n] }];
    const signals = caseSignals(t, []);
    item.signals = { "field:temperature": "-10" };
    item.generators = {
      "field:temperature": { mode: "random", min: "-20", max: "20" },
    };
    const payload = buildCasePayload(t, item, signals);
    expect(payload.packet.generators?.[0]).toMatchObject({
      fieldId: "temperature",
      kind: "i16",
      endian: "le",
    });
    expect(n.value).toBe("-10");
  });
  it("labels dynamic configurations separately from actual values and renders editable Rhai functions", () => {
    const { item, signals } = fixture();
    const rule = { mode: "function" as const, code: "return Hour();" };
    item.generators = { "pma:1": rule };
    expect(generatorLabel(item, "pma:1")).toBe("自定义函数");
    const html = renderToString(
      <SignalGeneratorEditor
        signal={signals[0]}
        value="0"
        rule={rule}
        disabled={false}
        change={() => {}}
      />,
    );
    expect(html).toContain("函数生成");
    expect(html).toContain("return Hour();");
    expect(html).toContain("Rhai");
    const text = {
      ...signals[0],
      kind: "string",
      pma: undefined,
      field: field("text", "string", "x"),
    };
    expect(() => generatorTarget(text, rule)).toThrow("常量");
  });
});
