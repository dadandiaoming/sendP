import { describe, expect, it } from "vitest";
import {
  bindFieldValue,
  fieldVariable,
  fieldVariableNames,
  fieldValuePatch,
} from "./fieldVariables";
import { field, initialWorkspace } from "./types";
import { buildCasePayload, newCase, newProject } from "./projectModel";

describe("field variable defaults", () => {
  it("binds a literal as the default without changing existing variables", () => {
    const defaults = { carriage: "1" };
    const f = field("CRC", "hex", "AC 6C");
    expect(bindFieldValue(f, defaults, " crcHex ")).toEqual({
      value: "${crcHex}",
      variables: { carriage: "1", crcHex: "AC 6C" },
    });
    expect(defaults).toEqual({ carriage: "1" });
    expect(bindFieldValue(f, defaults, "carriage").variables.carriage).toBe(
      "1",
    );
  });
  it("renames or removes a binding while preserving its default and other references", () => {
    const f = field("车厢", "u8", "${carriage}");
    const defaults = { carriage: "7" };
    expect(bindFieldValue(f, defaults, "car")).toEqual({
      value: "${car}",
      variables: { carriage: "7", car: "7" },
    });
    expect(bindFieldValue(f, defaults, "")).toEqual({
      value: "7",
      variables: defaults,
    });
    for (const name of ["seq", "timestamp", "random", "a{b}", "a\nb"])
      expect(() => bindFieldValue(f, defaults, name)).toThrow("变量名");
  });
  it("finds defaults used by values, repeats and conditions, excluding builtins", () => {
    const f = field("结构", "group", "${carriage}-${seq}-${carriage}");
    f.repeat = "${count}";
    f.condition = {
      variable: "enabled",
      equals: "${expected}-${timestamp}-${random}",
    };
    expect(fieldVariableNames(f)).toEqual([
      "carriage",
      "count",
      "expected",
      "enabled",
    ]);
    expect(fieldVariable("${carriage}")).toBe("carriage");
    expect(fieldVariable("prefix-${carriage}")).toBeUndefined();
    expect(fieldVariable("${seq}")).toBeUndefined();
  });
  it("uses edited field defaults for inherited cases and preserves explicit case overrides", () => {
    const ws = initialWorkspace();
    const template = ws.templates[0];
    template.fields = [field("车厢", "u8", "${carriage}")];
    template.variables = { carriage: "7" };
    expect(
      fieldValuePatch(template.fields[0], template.variables, "9"),
    ).toEqual({
      variables: { carriage: "9" },
    });
    expect(fieldValuePatch(field("数据", "hex", "AA"), {}, "AB")).toEqual({
      value: "AB",
    });
    const item = newCase(newProject(ws));
    expect(buildCasePayload(template, item, []).packet.variables.carriage).toBe(
      "7",
    );
    item.variables = { carriage: "8" };
    expect(buildCasePayload(template, item, []).packet.variables.carriage).toBe(
      "8",
    );
    expect(template.fields[0].value).toBe("${carriage}");
    expect(template.variables.carriage).toBe("7");
  });
});
