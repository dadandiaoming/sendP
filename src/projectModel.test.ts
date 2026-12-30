import { describe, expect, it } from "vitest";
import {
  actualSignalValue,
  buildCasePayload,
  buildKafkaCasePayload,
  caseSignals,
  newCase,
  newProject,
  normalizeProtocolProjectId,
} from "./projectModel";
import type { PointTable } from "./pointTables";
import {
  createPma8tTemplate,
  field,
  initialWorkspace,
  validateWorkspace,
} from "./types";
import type { Packet } from "./types";
import {
  defaultPayload,
  payloadBytes,
  setSignalValue,
  signalValue,
} from "./pma8tSignals";
import type { Pma8tSignal } from "./pma8tSignals";

const signal = (
  row: number,
  offset: number,
  kind = "UNSIGNED16",
  bit = 0,
): Pma8tSignal => ({
  row,
  offset,
  kind,
  bit,
  id: `VID${row}`,
  name: `信号 ${row}`,
  system: "测试系统",
  car: "MP2",
  port: "",
  description: "",
  note: "",
});

describe("project case packets", () => {
  it("merges all per-case variable overrides without changing defaults or other cases, including explicit empty values", () => {
    const ws = initialWorkspace();
    const template = ws.templates[0];
    template.variables = {
      message: "默认",
      carriage: "1",
      crcHex: "00 00",
      trainNumber: "1106",
    };
    const project = newProject(ws);
    const a = newCase(project),
      b = newCase(project);
    a.variables = {
      message: "用例 A",
      carriage: "7",
      crcHex: "AC 6C",
      trainNumber: "4",
    };
    a.trainNumber = "12";
    const before = structuredClone(template);
    expect(buildCasePayload(template, a, []).packet.variables).toEqual(
      a.variables,
    );
    expect(buildCasePayload(template, b, []).packet.variables).toEqual(
      template.variables,
    );
    a.variables.message = "";
    expect(buildCasePayload(template, a, []).packet.variables.message).toBe("");
    delete a.variables.message;
    expect(buildCasePayload(template, a, []).packet.variables.message).toBe(
      "默认",
    );
    expect(template).toEqual(before);
    project.cases = [a];
    ws.projects = [project];
    expect(() =>
      validateWorkspace(JSON.parse(JSON.stringify(ws))),
    ).not.toThrow();
    a.variables = { seq: "999" };
    expect(() => buildCasePayload(template, a, [])).toThrow("内置");
    expect(() => validateWorkspace(ws)).toThrow("内置");
    a.variables = { carriage: 7 as unknown as string };
    expect(() => buildCasePayload(template, a, [])).toThrow("变量");
  });
  it("applies independent case trains without changing the template, supports legacy defaults and validates imports", () => {
    const template = createPma8tTemplate();
    const project = newProject(initialWorkspace());
    const a = newCase(project),
      b = newCase(project);
    a.trainNumber = "4";
    b.trainNumber = "12";
    const baseline = template.variables.trainNumber;
    expect(buildCasePayload(template, a, []).packet.variables.trainNumber).toBe(
      "0004",
    );
    expect(buildCasePayload(template, b, []).packet.variables.trainNumber).toBe(
      "0012",
    );
    expect(template.variables.trainNumber).toBe(baseline);
    delete a.trainNumber;
    expect(buildCasePayload(template, a, []).packet.variables.trainNumber).toBe(
      baseline,
    );
    a.trainNumber = "12345";
    expect(() => buildCasePayload(template, a, [])).toThrow("列车");
    const ws = initialWorkspace();
    project.templateId = ws.templates[0].id;
    project.connectionIds = [ws.connections[0].id];
    b.connectionId = ws.connections[0].id;
    b.connectionIds = [b.connectionId];
    ws.projects = [project];
    project.cases = [b];
    project.trainNumbers = ["4", "12"];
    expect(() =>
      validateWorkspace(JSON.parse(JSON.stringify(ws))),
    ).not.toThrow();
    b.trainNumber = "bad";
    expect(() => validateWorkspace(ws)).toThrow("列车");
  });

  it("starts from workbook defaults and keeps unselected bytes, independent of edits to the workbench", () => {
    const template = createPma8tTemplate();
    const a = signal(1, 35),
      b = signal(2, 37);
    const baseline = payloadBytes(defaultPayload());
    template.fields.find((f) => f.id === "payload")!.value = Array.from(
      setSignalValue(baseline, b, "4321"),
      (v) => v.toString(16).padStart(2, "0"),
    ).join(" ");
    const project = newProject(initialWorkspace());
    const item = newCase(project);
    item.signals = { "pma:1": "1234" };
    const payload = buildCasePayload(
      template,
      item,
      caseSignals(template, [a, b]),
    );
    const output = payloadBytes(
      payload.packet.fields.find((f) => f.id === "payload")!.value,
    );
    expect(signalValue(output, a)).toBe(1234);
    expect(signalValue(output, b)).toBe(signalValue(baseline, b));
    expect([...output.slice(2)]).toEqual([...baseline.slice(2)]);
    expect(
      signalValue(
        payloadBytes(template.fields.find((f) => f.id === "payload")!.value),
        b,
      ),
    ).toBe(4321);
    const second = buildCasePayload(
      template,
      newCase(project),
      caseSignals(template, [a, b]),
    );
    expect(
      payloadBytes(second.packet.fields.find((f) => f.id === "payload")!.value),
    ).toEqual(baseline);
  });
  it("preserves other Boolean bits and rejects conflicting shared byte overrides and out-of-range values", () => {
    const t = createPma8tTemplate();
    const item = newCase(newProject(initialWorkspace()));
    const word = signal(1, 35, "UNSIGNED8"),
      bit = signal(2, 35, "BOOLEAN1", 2);
    const definitions = caseSignals(t, [word, bit]);
    item.signals = { "pma:1": "4", "pma:2": "1" };
    expect(() => buildCasePayload(t, item, definitions)).not.toThrow();
    item.signals["pma:2"] = "0";
    expect(() => buildCasePayload(t, item, definitions)).toThrow("冲突");
    item.signals = { "pma:1": "256" };
    expect(() => buildCasePayload(t, item, definitions)).toThrow("取值范围");
  });
  it("overrides generic nested fields without changing computed fields or the template", () => {
    const ws = initialWorkspace();
    const t = ws.templates[0];
    const inner = field("嵌套值", "u16", "7");
    const group = field("子结构", "group");
    group.children = [inner];
    t.fields.push(group);
    const definitions = caseSignals(t, []);
    const item = newCase(newProject(ws));
    item.signals[`field:${inner.id}`] = "99";
    const payload = buildCasePayload(t, item, definitions);
    expect(payload.packet.fields.at(-1)?.children[0].value).toBe("99");
    expect(inner.value).toBe("7");
    expect(
      definitions.some((s) => s.kind === "length" || s.kind === "crc16"),
    ).toBe(false);
    item.signals["field:deleted"] = "1";
    expect(() => buildCasePayload(t, item, definitions)).toThrow("已不存在");
  });
  it("uses the actual payload span to decode transmitted values even when the header layout changes", () => {
    const t = createPma8tTemplate();
    const a = signal(1, 35);
    const def = caseSignals(t, [a])[0];
    const body = setSignalValue(payloadBytes(defaultPayload()), a, "4095");
    const packet: Packet = {
      bytes: [],
      hex: "",
      spans: [{ id: "payload", name: "载荷", offset: 42, length: body.length }],
    };
    expect(
      actualSignalValue([...new Array(42).fill(0), ...body], packet, def),
    ).toBe("4095");
    expect(actualSignalValue([], packet, def)).toBe("—");
  });
  it("decodes generic big-endian integers and nested fields from sent bytes", () => {
    const ws = initialWorkspace();
    const t = ws.templates[0];
    const a = field("测试值", "u16", "${seq}");
    a.endian = "be";
    const group = field("嵌套", "group");
    group.children = [a];
    t.fields = [group];
    const def = caseSignals(t, [])[0];
    const packet: Packet = {
      bytes: [],
      hex: "",
      spans: [
        {
          id: group.id,
          name: group.name,
          offset: 0,
          length: 2,
          children: [{ id: a.id, name: a.name, offset: 0, length: 2 }],
        },
      ],
    };
    expect(actualSignalValue([0x12, 0x34], packet, def)).toBe("4660");
  });
  it("roundtrips project cases through workspace export and rejects broken references and invalid scheduling", () => {
    const ws = initialWorkspace();
    const project = newProject(ws);
    project.cases = [newCase(project)];
    ws.projects = [project];
    const imported = JSON.parse(JSON.stringify(ws));
    expect(() => validateWorkspace(imported)).not.toThrow();
    imported.projects[0].cases[0].connectionId = "missing";
    imported.projects[0].cases[0].connectionIds = ["missing"];
    expect(() => validateWorkspace(imported)).toThrow("不存在");
    project.cases[0].intervalMs = 0;
    expect(() => validateWorkspace(ws)).toThrow("用例配置");
  });

  it("builds full-table Kafka JSON with unselected defaults, selected overrides, auto p_id and 5-digit train_id", () => {
    expect(normalizeProtocolProjectId("PMA8S")).toBe("A8S");
    expect(normalizeProtocolProjectId("000A8S")).toBe("A8S");
    expect(normalizeProtocolProjectId("PMA8T")).toBe("A8T");

    const ws = initialWorkspace();
    const table: PointTable = {
      source: {
        id: "full-a8s",
        name: "A8S 全量表",
        fieldId: "payload",
        baseOffset: 35,
        endian: "be",
        payloadLength: 1,
        signalCount: 3,
        sourceFile: "a8s.xlsx",
        sheet: "全量表",
        fullTable: true,
        projectCode: "PMA8S",
      },
      defaultPayloadHex: "00",
      signals: [
        {
          id: "30000811050",
          packageId: "8",
          projectCode: "PMA8S",
          defaultValue: "0",
          row: 2,
          system: "TCMS",
          car: "1",
          port: "100",
          name: "开关信号",
          description: "默认0",
          note: "",
          kind: "BOOLEAN1",
          offset: 35,
          bit: 0,
        },
        {
          id: "30000404610",
          packageId: "4",
          projectCode: "PMA8S",
          defaultValue: "0.00",
          row: 3,
          system: "TCMS",
          car: "1",
          port: "100",
          name: "电压信号",
          description: "保留两位小数默认值",
          note: "",
          kind: "REAL32",
          offset: 35,
          bit: 0,
        },
        {
          id: "30001201760",
          packageId: "12",
          projectCode: "PMA8S",
          defaultValue: "3.0.1.10",
          row: 4,
          system: "TCMS",
          car: "1",
          port: "100",
          name: "软件版本",
          description: "版本号默认值",
          note: "",
          kind: "UNSIGNED32",
          offset: 35,
          bit: 0,
        },
      ],
    };
    const template = {
      ...ws.templates[0],
      mode: "excel" as const,
      profile: "excel-points-v1",
      signalTable: table.source,
      fields: [],
      variables: {},
    };
    const definitions = caseSignals(template, table.signals, table);
    const project = newProject(ws);
    const item = newCase(project);
    item.intervalMs = 500;
    item.trainNumber = "39";
    item.signals = {
      "point:30000811050": "1",
    };

    const payload = buildKafkaCasePayload(template, item, definitions);
    expect(payload.mode).toBe("kafka-signals");
    const parsed = JSON.parse(payload.value);
    expect(Object.keys(parsed)).toEqual([
      "packKey",
      "signals",
      "time",
      "train_id",
      "p_id",
    ]);
    expect(parsed.packKey).toBe(String(parsed.time));
    expect(parsed.train_id).toBe("00039");
    expect(parsed.p_id).toBe("A8S");
    expect(parsed.signals).toEqual({
      "30000811050": "1",
      "30000404610": "0.00",
      "30001201760": "3.0.1.10",
    });

    const sentBytes = new TextEncoder().encode(payload.value);
    expect(actualSignalValue(sentBytes, { spans: [] }, definitions[0])).toBe(
      "1",
    );
    expect(actualSignalValue(sentBytes, { spans: [] }, definitions[1])).toBe(
      "0.00",
    );
    expect(actualSignalValue(sentBytes, { spans: [] }, definitions[2])).toBe(
      "3.0.1.10",
    );
  });
});
