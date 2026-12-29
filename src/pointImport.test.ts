import { describe, expect, it } from "vitest";
import {
  mapColumns,
  chooseHeader,
  migratePointCases,
  applyPointTable,
  removePointSignals,
  excelColumnName,
  requiredColumns,
} from "./pointImport";
import { contextualSignals, validatePointTable } from "./pointTables";
import type { PointTable } from "./pointTables";
import {
  initialWorkspace,
  createPma8tTemplate,
  validateWorkspace,
  validateTemplate,
  field,
} from "./types";
import {
  newProject,
  newCase,
  caseSignals,
  buildCasePayload,
  actualSignalValue,
} from "./projectModel";
import {
  createProjectWorkspace,
  BLANK_TEMPLATE_ID,
  EXCEL_TEMPLATE_ID,
  projectReadiness,
} from "./projectWorkflow";
import { payloadBytes, setSignalValue, signalValue } from "./pma8tSignals";
const point = (
  id: string,
  row: number,
  offset: number,
  kind = "UNSIGNED16",
) => ({
  id,
  row,
  offset,
  kind,
  bit: 0,
  name: id,
  description: "",
  system: "",
  port: "",
  car: "",
  note: "",
});
const table = (): PointTable => ({
  source: {
    id: "project-a",
    name: "项目A",
    fieldId: "custom-payload",
    baseOffset: 20,
    endian: "le",
    payloadLength: 5,
    signalCount: 3,
    sourceFile: "A.xlsx",
    sheet: "全量表",
  },
  signals: [
    point("A", 2, 20),
    point("B", 3, 22),
    { ...point("C", 4, 24, "BOOLEAN1"), bit: 3 },
  ],
  defaultPayloadHex: "34 12 CD AB 08",
});
describe("project Excel point tables", () => {
  it("rejects point imports and forged point bindings on manual templates", () => {
    const next = createProjectWorkspace(
      initialWorkspace(),
      "手工项目",
      BLANK_TEMPLATE_ID,
    );
    const template = next.workspace.templates.find(
      (t) => t.id === next.project.templateId,
    )!;
    expect(() =>
      applyPointTable(next.workspace, next.project, template, table(), []),
    ).toThrow("空模板不支持");
    template.fields = [
      {
        ...field("载荷", "hex", table().defaultPayloadHex),
        id: table().source.fieldId,
      },
    ];
    template.signalTable = table().source;
    expect(() => validateTemplate(template)).toThrow("空模板不支持");
    expect(() => buildCasePayload(template, newCase(next.project), [])).toThrow(
      "空模板不支持",
    );
  });
  it("requires an uploaded table even for JSON and becomes ready after import with per-case overrides", () => {
    const next = createProjectWorkspace(
      initialWorkspace(),
      "点表项目",
      EXCEL_TEMPLATE_ID,
    );
    next.project.connectionIds = [next.workspace.connections[0].id];
    next.workspace.connections[0].protocol = "websocket";
    next.workspace.connections[0].websocketUrl = "ws://localhost:9000";
    const template = next.workspace.templates.find(
      (t) => t.id === next.project.templateId,
    )!;
    template.fields = [field("手工字段不能代替点表", "u8", "1")];
    const item = newCase(next.project);
    item.jsonText = '{"value":1}';
    expect(projectReadiness(next.workspace, next.project).issues).toContain(
      "请先上传Excel信号表",
    );
    expect(() => buildCasePayload(template, item, [])).toThrow("请先上传");
    const imported = applyPointTable(
      next.workspace,
      next.project,
      template,
      table(),
      [],
    );
    const configured = imported.templates.find((t) => t.id === template.id)!;
    expect(configured.mode).toBe("excel");
    expect(projectReadiness(imported, next.project).packet).toBe(true);
    validateWorkspace(JSON.parse(JSON.stringify(imported)));
    delete item.jsonText;
    item.signals = { "point:A": "99" };
    const definitions = caseSignals(
      configured,
      contextualSignals(table()),
      table(),
    );
    const payload = buildCasePayload(configured, item, definitions);
    expect(
      payload.packet.fields.find((f) => f.id === table().source.fieldId)?.value,
    ).toBe("63 00 cd ab 08");
    expect(
      configured.fields.find((f) => f.id === table().source.fieldId)?.value,
    ).toBe(table().defaultPayloadHex);
  });
  it("identifies Excel column letters and package IDs required for location validation", () => {
    expect([0, 25, 26, 51, 52, 255].map(excelColumnName)).toEqual([
      "A",
      "Z",
      "AA",
      "AZ",
      "BA",
      "IV",
    ]);
    expect(requiredColumns).toContain("package");
    expect(
      mapColumns(["信号VID", "Type", "Byte_Offset", "Bit_Offset", "包 ID"]),
    ).toEqual({ id: 0, kind: 1, offset: 2, bit: 3, package: 4 });
  });
  it("chooses each sheet's own header and clears absent mappings", () => {
    const sheet = {
      name: "另一个Sheet",
      rows: 4,
      columns: 5,
      preview: [
        ["说明"],
        ["包编号", "ByteOffset", "数据类型", "VID", "名称"],
        ["P1", "35", "BOOL", "A", "门状态"],
      ],
    };
    const chosen = chooseHeader([sheet]);
    expect(chosen).toMatchObject({ sheet: sheet.name, row: 2 });
    expect(mapColumns(sheet.preview[chosen.row - 1])).toEqual({
      package: 0,
      offset: 1,
      kind: 2,
      id: 3,
      name: 4,
    });
    expect(mapColumns([])).toEqual({});
    expect(
      chooseHeader([{ name: "空Sheet", rows: 0, columns: 0, preview: [] }]),
    ).toMatchObject({ sheet: "空Sheet", row: 1 });
  });
  it("finds a non-first header and maps offset and port offset independently", () => {
    const sheets = [
      { name: "notes", rows: 2, columns: 1, preview: [["说明"]] },
      {
        name: "全量表",
        rows: 4,
        columns: 7,
        preview: [
          ["标题"],
          [
            "VID",
            "数据类型",
            "字节偏移",
            "端口内偏移",
            "默认值",
            "位偏移",
            "项目号",
          ],
        ],
      },
    ];
    expect(chooseHeader(sheets)).toMatchObject({ sheet: "全量表", row: 2 });
    expect(mapColumns(sheets[1].preview[1])).toMatchObject({
      id: 0,
      kind: 1,
      offset: 2,
      default: 4,
      bit: 5,
      project: 6,
    });
  });
  it("builds project defaults, overrides selected signals and decodes actual payload spans", () => {
    const t = table();
    validatePointTable(t);
    const template = createPma8tTemplate();
    template.profile = "excel-points-v1";
    template.signalTable = t.source;
    template.fields.find((f) => f.id === "payload")!.id = t.source.fieldId;
    const definitions = caseSignals(template, contextualSignals(t), t);
    expect(definitions.map((s) => s.defaultValue)).toEqual([
      "4660",
      "43981",
      "1",
    ]);
    const c = newCase(newProject(initialWorkspace()));
    c.signals = { "point:A": "99" };
    const payload = buildCasePayload(template, c, definitions);
    const bytes = payloadBytes(
      payload.packet.fields.find((f) => f.id === t.source.fieldId)!.value,
    );
    expect([...bytes]).toEqual([99, 0, 205, 171, 8]);
    expect(
      actualSignalValue(
        [0, 0, ...bytes],
        {
          spans: [
            {
              id: t.source.fieldId,
              name: "payload",
              offset: 2,
              length: 5,
              children: [],
            },
          ],
        },
        definitions[1],
      ),
    ).toBe("43981");
    c.generators = { "point:A": { mode: "function", code: "return index;" } };
    expect(
      buildCasePayload(template, c, definitions).packet.generators?.[0],
    ).toMatchObject({
      fieldId: t.source.fieldId,
      byteOffset: 0,
      endian: "le",
      defaultValue: "4660",
    });
    expect(() => buildCasePayload(template, c, [])).toThrow("已不存在");
  });
  it("migrates by VID and kind instead of Excel row, preserving rules and other projects", () => {
    const ws = initialWorkspace(),
      template = createPma8tTemplate();
    template.id = "isolated-template";
    ws.templates.push(template);
    const p = newProject(ws);
    p.templateId = template.id;
    const c = newCase(p);
    c.signals = { "pma:2": "19", "pma:3": "20" };
    c.generators = { "pma:2": { mode: "function", code: "return index;" } };
    p.cases = [c];
    const other = {
      ...structuredClone(p),
      id: "other",
      templateId: ws.templates[0].id,
      cases: [],
    };
    ws.projects = [p, other];
    const old = caseSignals(template, [
        point("A", 2, 35),
        point("missing", 3, 37),
      ]),
      t = table();
    t.signals[0].row = 99;
    const migration = migratePointCases([c], old, t);
    expect(migration).toMatchObject({ retained: 1, removed: 1 });
    expect(migration.cases[0].signals).toEqual({ "point:A": "19" });
    expect(migration.cases[0].generators?.["point:A"]).toEqual(
      c.generators["pma:2"],
    );
    const next = applyPointTable(ws, p, template, t, old);
    validateWorkspace(next);
    expect(next.projects?.[1]).toBe(other);
    expect(
      next.templates.find((x) => x.id === template.id)?.signalTable,
    ).toEqual(t.source);
    expect(template.signalTable).toBeUndefined();
  });
  it("rejects invalid point metadata and handles floats and exact 64-bit values", () => {
    const t = table();
    t.signals[1].id = "A";
    expect(() => validatePointTable(t)).toThrow("重复");
    const f = {
      ...point("F", 1, 0, "REAL32"),
      baseOffset: 0,
      endian: "le" as const,
    };
    expect(signalValue(setSignalValue(new Uint8Array(4), f, "1.5"), f)).toBe(
      1.5,
    );
    const integer = { ...f, kind: "UNSIGNED64" };
    const bytes = setSignalValue(
      new Uint8Array(8),
      integer,
      "18446744073709551615",
    );
    expect(signalValue(bytes, integer)).toBe(18446744073709551615n);
    expect(() =>
      setSignalValue(bytes, integer, "18446744073709551616"),
    ).toThrow();
  });
});

describe("bulk deletion of imported signals", () => {
  function fixture() {
    const ws = initialWorkspace(),
      template = createPma8tTemplate(),
      points = table();
    template.id = "bulk-template";
    template.profile = "excel-points-v1";
    template.signalTable = points.source;
    template.fields.find((f) => f.id === "payload")!.id = points.source.fieldId;
    template.fields.find((f) => f.id === points.source.fieldId)!.value =
      "63 00 CD AB 08";
    ws.templates.push(template);
    const project = newProject(ws);
    project.templateId = template.id;
    const item = newCase(project);
    item.signals = { "point:A": "19", "point:B": "20" };
    item.generators = {
      "point:A": { mode: "function", code: "return index;" },
      "point:B": { mode: "random", min: "1", max: "20" },
    };
    project.cases = [item];
    const otherTemplate = {
      ...structuredClone(template),
      id: "bulk-other-template",
    };
    ws.templates.push(otherTemplate);
    const other = {
      ...structuredClone(project),
      id: "other-project",
      templateId: otherTemplate.id,
    };
    ws.projects = [project, other];
    return { ws, template, points, project, other };
  }
  it("keeps Excel fault bits tied to their VID, byte order and base offset on replacement or deletion", () => {
    const { ws, template, points, project } = fixture();
    const item = project.cases[0];
    item.signals = { "point:A": "19", "point:B": "20", "point:C": "0" };
    item.generators = {};
    item.scenario = {
      repeat: true,
      stages: [
        { name: "正常", durationMs: 1000, transition: "step" },
        { name: "故障", durationMs: 1000, transition: "linear" },
      ],
      tracks: { "point:A": ["19", "44"], "point:C": ["0", "1"] },
    };
    const definitions = caseSignals(
      template,
      contextualSignals(points),
      points,
    );
    const payload = buildCasePayload(template, item, definitions);
    expect(payload.packet.generators).toMatchObject([
      {
        id: "A",
        fieldId: "custom-payload",
        byteOffset: 0,
        kind: "u16",
        endian: "le",
        rule: {
          mode: "timeline",
          stages: [{ value: "19" }, { value: "44", linear: true }],
        },
      },
      { id: "B", byteOffset: 2, rule: { mode: "constant", value: "20" } },
      {
        id: "C",
        byteOffset: 4,
        bit: 3,
        kind: "bool",
        rule: {
          mode: "timeline",
          stages: [{ value: "0" }, { value: "1", linear: false }],
        },
      },
    ]);
    const replacement = structuredClone(points);
    replacement.signals[0].kind = "INTEGER16";
    replacement.signals[2].row = 111;
    const migrated = migratePointCases([item], definitions, replacement);
    expect(migrated.cases[0].scenario?.tracks).toEqual({
      "point:C": ["0", "1"],
    });
    const partial = removePointSignals(ws, project, template, points, ["C"]);
    expect(partial.workspace.projects?.[0].cases[0].scenario?.tracks).toEqual({
      "point:A": ["19", "44"],
    });
    const removed = removePointSignals(ws, project, template, points, [
      "C",
      "A",
    ]);
    expect(removed.workspace.projects?.[0].cases[0].scenario).toBeUndefined();
    expect(item.scenario.tracks).toHaveProperty("point:C");
  });
  it("removes selected metadata and case rules without compacting bytes or changing other projects", () => {
    const { ws, template, points, project, other } = fixture();
    const result = removePointSignals(ws, project, template, points, [
      "A",
      "C",
      "A",
    ]);
    expect(result).toMatchObject({ removed: 2, removedOverrides: 1 });
    expect(result.table?.signals.map((s) => [s.id, s.offset, s.row])).toEqual([
      ["B", 22, 3],
    ]);
    expect(result.table?.source.id).not.toBe(points.source.id);
    expect(result.table?.source).toMatchObject({
      signalCount: 1,
      payloadLength: 5,
      baseOffset: 20,
    });
    expect(result.table?.defaultPayloadHex).toBe(points.defaultPayloadHex);
    expect(
      result.workspace.templates.find((t) => t.id === template.id)?.fields,
    ).toBe(template.fields);
    expect(result.workspace.projects?.[0].cases[0].signals).toEqual({
      "point:B": "20",
    });
    expect(result.workspace.projects?.[0].cases[0].generators).toEqual({
      "point:B": { mode: "random", min: "1", max: "20" },
    });
    expect(result.workspace.projects?.[1]).toBe(other);
    expect(points.signals).toHaveLength(3);
    expect(project.cases[0].signals["point:A"]).toBe("19");
    validatePointTable(result.table);
    validateWorkspace(result.workspace);
  });
  it("clears the binding when every signal is deleted and rejects empty or stale selections", () => {
    const { ws, template, points, project } = fixture();
    const result = removePointSignals(ws, project, template, points, [
      "A",
      "B",
      "C",
    ]);
    expect(result.table).toBeUndefined();
    expect(
      result.workspace.templates.find((t) => t.id === template.id)?.signalTable,
    ).toBeUndefined();
    expect(
      result.workspace.templates.find((t) => t.id === template.id)?.fields,
    ).toBe(template.fields);
    expect(result.workspace.projects?.[0].cases[0]).toMatchObject({
      signals: {},
      generators: {},
    });
    validateWorkspace(result.workspace);
    expect(() => removePointSignals(ws, project, template, points, [])).toThrow(
      "请选择",
    );
    expect(() =>
      removePointSignals(ws, project, template, points, ["missing"]),
    ).toThrow("请选择");
    expect(() =>
      removePointSignals(
        ws,
        project,
        { ...template, signalTable: { ...points.source, id: "stale" } },
        points,
        ["A"],
      ),
    ).toThrow("已更新");
    const shared = {
      ...ws,
      projects: ws.projects!.map((p) => ({ ...p, templateId: template.id })),
    };
    expect(() =>
      removePointSignals(shared, project, template, points, ["A"]),
    ).toThrow("共用");
  });
});
