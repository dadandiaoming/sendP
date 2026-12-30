import { describe, expect, it } from "vitest";
import {
  connectionIssue,
  createProjectWorkspace,
  isolateProjectOwnership,
  deleteProjectWorkspace,
  projectReadiness,
  BLANK_TEMPLATE_ID,
  projectTemplateOptions,
  EXCEL_TEMPLATE_ID,
  PROJECT_PACKET_TEMPLATE_ID,
  projectPacketSources,
} from "./projectWorkflow";
import { caseConnectionIds, newCase, newProject } from "./projectModel";
import {
  initialWorkspace,
  newConnection,
  validateWorkspace,
  field,
} from "./types";
import type { Workspace } from "./types";

describe("project setup workflow", () => {
  it("offers manual, Excel and existing-project packet templates", () => {
    const ws = initialWorkspace();
    ws.templates.push({
      ...structuredClone(ws.templates[1]),
      id: "copy",
      name: "副本 副本",
    });
    const next = createProjectWorkspace(ws, "已有项目", BLANK_TEMPLATE_ID);
    const before = structuredClone(next.workspace);
    expect(
      projectTemplateOptions(next.workspace).map((t) => [t.id, t.name]),
    ).toEqual([
      [BLANK_TEMPLATE_ID, "空模板"],
      [EXCEL_TEMPLATE_ID, "Excel 信号表模板"],
      [PROJECT_PACKET_TEMPLATE_ID, "复刻已有项目动态报文"],
    ]);
    expect(next.workspace).toEqual(before);
    expect(() =>
      createProjectWorkspace(ws, "不能复制", ws.templates[0].id),
    ).toThrow("请选择");
  });
  it("clones nested dynamic fields and their references without linking edits to the source", () => {
    const source = createProjectWorkspace(
      initialWorkspace(),
      "来源项目",
      BLANK_TEMPLATE_ID,
    );
    const template = source.workspace.templates.find(
      (t) => t.id === source.project.templateId,
    )!;
    const group = field("载荷", "group");
    group.children = [
      field("车号", "string", "${trainNumber}"),
      field("采样时间", "datetime8"),
    ];
    const length = field("载荷长度", "length");
    length.range = [group.id];
    template.fields = [group, length];
    template.variables = { trainNumber: "0015", custom: "42" };
    template.description = "动态协议";
    source.project.connectionIds = [source.workspace.connections[0].id];
    source.project.cases = [newCase(source.project)];
    const before = structuredClone(source.workspace);
    const next = createProjectWorkspace(
      source.workspace,
      "复刻项目",
      PROJECT_PACKET_TEMPLATE_ID,
      source.project.id,
    );
    const copied = next.workspace.templates.find(
      (t) => t.id === next.project.templateId,
    )!;
    expect(copied.id).not.toBe(template.id);
    expect(copied.name).toBe("复刻项目 · 报文构造");
    expect(copied.fields).toEqual(template.fields);
    expect(copied.fields[0]).not.toBe(template.fields[0]);
    expect(copied.variables).toEqual(template.variables);
    expect(next.project.connectionIds).toEqual([]);
    expect(next.project.cases).toEqual([]);
    expect(next.project.configured).toBe(false);
    copied.fields[0].children[0].value = "9999";
    copied.variables.custom = "99";
    expect(template.fields[0].children[0].value).toBe("${trainNumber}");
    expect(template.variables.custom).toBe("42");
    expect(source.workspace).toEqual(before);
    expect(() => validateWorkspace(next.workspace)).not.toThrow();
    const afterDelete = deleteProjectWorkspace(
      next.workspace,
      source.project.id,
    );
    expect(afterDelete.templates.find((t) => t.id === copied.id)).toEqual(
      copied,
    );
    expect(() => validateWorkspace(afterDelete)).not.toThrow();
  });
  it("preserves Excel mode, payload and point-table metadata as an independent snapshot", () => {
    const source = createProjectWorkspace(
      initialWorkspace(),
      "Excel来源",
      EXCEL_TEMPLATE_ID,
    );
    const template = source.workspace.templates.find(
      (t) => t.id === source.project.templateId,
    )!;
    const payload = field("信号载荷", "hex", "00 01");
    template.fields = [payload];
    template.profile = "excel-points-v1";
    template.signalTable = {
      id: "points",
      name: "全量表",
      fieldId: payload.id,
      baseOffset: 35,
      endian: "be",
      payloadLength: 2,
      signalCount: 1,
      sourceFile: "points.xlsx",
      sheet: "全量表",
    };
    const result = createProjectWorkspace(
      source.workspace,
      "Excel复刻",
      PROJECT_PACKET_TEMPLATE_ID,
      source.project.id,
    );
    const copy = result.workspace.templates.find(
      (t) => t.id === result.project.templateId,
    )!;
    expect(copy.mode).toBe("excel");
    expect(copy.profile).toBe("excel-points-v1");
    expect(copy.signalTable).toEqual(template.signalTable);
    expect(copy.signalTable).not.toBe(template.signalTable);
    expect(copy.fields[0].value).toBe("00 01");
    copy.signalTable!.endian = "le";
    expect(template.signalTable.endian).toBe("be");
    expect(() => validateWorkspace(result.workspace)).not.toThrow();
  });
  it("requires an available source project with packet fields", () => {
    const source = createProjectWorkspace(
      initialWorkspace(),
      "空项目",
      BLANK_TEMPLATE_ID,
    );
    expect(projectPacketSources(source.workspace)).toEqual([]);
    expect(() =>
      createProjectWorkspace(
        source.workspace,
        "复刻",
        PROJECT_PACKET_TEMPLATE_ID,
        source.project.id,
      ),
    ).toThrow("来源项目");
    expect(() =>
      createProjectWorkspace(
        source.workspace,
        "复刻",
        PROJECT_PACKET_TEMPLATE_ID,
        "missing",
      ),
    ).toThrow("来源项目");
    source.workspace.templates.find(
      (t) => t.id === source.project.templateId,
    )!.fields = [field("字节", "u8", "1")];
    expect(
      projectPacketSources(source.workspace).map(({ project }) => project.id),
    ).toEqual([source.project.id]);
  });
  it("creates independent empty templates with persisted modes and no point data", () => {
    const ws = initialWorkspace();
    for (const [id, mode] of [
      [BLANK_TEMPLATE_ID, "manual"],
      [EXCEL_TEMPLATE_ID, "excel"],
    ] as const) {
      const next = createProjectWorkspace(ws, "从零配置", id);
      const template = next.workspace.templates.find(
        (t) => t.id === next.project.templateId,
      )!;
      expect(template).toMatchObject({ mode, fields: [], variables: {} });
      expect(template.profile).toBeUndefined();
      expect(template.signalTable).toBeUndefined();
      const restored: Workspace = JSON.parse(JSON.stringify(next.workspace));
      validateWorkspace(restored);
      expect(restored.templates.find((t) => t.id === template.id)?.mode).toBe(
        mode,
      );
      expect(projectReadiness(next.workspace, next.project).packet).toBe(false);
      template.fields.push(field("独立字段", "u8", "1"));
      expect(ws.templates.some((t) => t.id === template.id)).toBe(false);
    }
  });
  it("deletes a project's private configuration while preserving other projects and valid active selections", () => {
    const source = initialWorkspace();
    const first = createProjectWorkspace(source, "删除目标", BLANK_TEMPLATE_ID);
    const other = createProjectWorkspace(
      first.workspace,
      "保留项目",
      BLANK_TEMPLATE_ID,
    );
    const address = newConnection();
    const ws: Workspace = other.workspace;
    ws.connections.push(address);
    first.project.connectionIds = [address.id];
    first.project.cases = [newCase(first.project)];
    other.project.connectionIds = [source.connections[0].id];
    other.project.cases = [newCase(other.project)];
    ws.activeTemplate = first.project.templateId;
    ws.activeConnection = address.id;
    const before = structuredClone(ws);
    const next = deleteProjectWorkspace(ws, first.project.id);
    expect(next.projects).toEqual([other.project]);
    expect(next.templates.map((t) => t.id)).not.toContain(
      first.project.templateId,
    );
    expect(next.connections.map((c) => c.id)).not.toContain(address.id);
    expect(
      next.templates.find((t) => t.id === other.project.templateId),
    ).toEqual(ws.templates.find((t) => t.id === other.project.templateId));
    expect(() => validateWorkspace(next)).not.toThrow();
    expect(ws).toEqual(before);
    expect(() => deleteProjectWorkspace(next, first.project.id)).toThrow(
      "不存在",
    );
  });
  it("retains shared resources and existing active selections still used by a remaining project", () => {
    const ws = initialWorkspace();
    const a = newProject(ws),
      b = newProject(ws);
    b.cases = [newCase(b)];
    ws.projects = [a, b];
    const next = deleteProjectWorkspace(ws, a.id);
    expect(next.projects).toEqual([b]);
    expect(next.templates).toEqual(ws.templates);
    expect(next.connections).toEqual(ws.connections);
    expect(next.activeTemplate).toBe(ws.activeTemplate);
    expect(next.activeConnection).toBe(ws.activeConnection);
    expect(() => validateWorkspace(next)).not.toThrow();
  });
  it("keeps an empty workspace usable after deleting the final project and its last resources", () => {
    const ws = initialWorkspace();
    ws.templates = [ws.templates[0]];
    const project = newProject(ws);
    ws.projects = [project];
    const next = deleteProjectWorkspace(ws, project.id);
    expect(next.projects).toEqual([]);
    expect(next.templates.map((t) => t.id)).not.toContain(project.templateId);
    expect(next.connections.map((c) => c.id)).not.toContain(
      project.connectionIds[0],
    );
    expect(() => validateWorkspace(next)).not.toThrow();
    expect(() =>
      createProjectWorkspace(next, "重新创建", BLANK_TEMPLATE_ID),
    ).not.toThrow();
  });
  it("separates legacy shared templates and addresses while retaining signal overrides and case identity", () => {
    const ws = initialWorkspace();
    const a = newProject(ws),
      b = newProject(ws);
    b.cases = [newCase(b)];
    b.cases[0].signals = { "field:test": "12" };
    ws.projects = [a, b];
    const migrated = isolateProjectOwnership(ws);
    expect(migrated.projects![0].templateId).not.toBe(
      migrated.projects![1].templateId,
    );
    expect(migrated.projects![0].connectionIds[0]).not.toBe(
      migrated.projects![1].connectionIds[0],
    );
    const preserved = migrated.projects![1].cases[0];
    expect(preserved.id).toBe(b.cases[0].id);
    expect(preserved.signals).toEqual({ "field:test": "12" });
    expect(preserved.connectionIds).toEqual(
      migrated.projects![1].connectionIds,
    );
    expect(() => validateWorkspace(migrated)).not.toThrow();
    expect(isolateProjectOwnership(migrated)).toEqual(migrated);
    expect(ws.projects[0].templateId).toBe(ws.projects[1].templateId);
  });
  it("creates an unconfigured project with an independent report and no assumed communication addresses", () => {
    const ws = initialWorkspace();
    const source = ws.templates[0];
    const result = createProjectWorkspace(ws, "新项目", BLANK_TEMPLATE_ID);
    expect(result.project.configured).toBe(false);
    expect(result.project.connectionIds).toEqual([]);
    const owned = result.workspace.templates.find(
      (t) => t.id === result.project.templateId,
    )!;
    expect(owned.id).not.toBe(source.id);
    owned.fields.push(field("独立字段", "hex", "FF"));
    expect(source.fields[0].value).not.toBe("FF");
    expect(ws.projects).toBeUndefined();
    expect(projectReadiness(result.workspace, result.project).issues).toContain(
      "请至少配置一个通信地址",
    );
  });
  it("checks addresses and report without opening a connection", () => {
    const ws = initialWorkspace();
    const result = createProjectWorkspace(ws, "联调", BLANK_TEMPLATE_ID);
    result.project.connectionIds = [ws.connections[0].id];
    result.workspace.templates.find(
      (t) => t.id === result.project.templateId,
    )!.fields = [field("数据", "hex", "AA")];
    expect(projectReadiness(result.workspace, result.project).issues).toEqual(
      [],
    );
    result.workspace.connections[0].port = 0;
    expect(projectReadiness(result.workspace, result.project).addresses).toBe(
      false,
    );
    result.workspace.connections[0].protocol = "tcp-server";
    expect(connectionIssue(result.workspace.connections[0])).toBe("");
    result.workspace.templates.find(
      (t) => t.id === result.project.templateId,
    )!.fields = [];
    expect(projectReadiness(result.workspace, result.project).packet).toBe(
      false,
    );
  });
  it("roundtrips multiple selected addresses and accepts legacy one-address cases", () => {
    const ws = initialWorkspace();
    const next = createProjectWorkspace(ws, "多地址", BLANK_TEMPLATE_ID);
    const other = newConnection();
    next.workspace.connections.push(other);
    next.project.connectionIds = [ws.connections[0].id, other.id];
    const item = newCase(next.project);
    item.connectionIds = [...next.project.connectionIds];
    next.project.cases.push(item);
    expect(() =>
      validateWorkspace(JSON.parse(JSON.stringify(next.workspace))),
    ).not.toThrow();
    delete item.connectionIds;
    expect(caseConnectionIds(item)).toEqual([item.connectionId]);
    expect(() => validateWorkspace(next.workspace)).not.toThrow();
    item.connectionIds = [item.connectionId, "foreign"];
    expect(() => validateWorkspace(next.workspace)).toThrow("不存在");
  });
  it("rejects invalid create requests and malformed target lists", () => {
    const ws = initialWorkspace();
    expect(() => createProjectWorkspace(ws, " ", ws.templates[0].id)).toThrow(
      "名称",
    );
    const next = createProjectWorkspace(ws, "测试", BLANK_TEMPLATE_ID);
    next.project.connectionIds = [ws.connections[0].id];
    const item = newCase(next.project);
    next.project.cases = [item];
    item.connectionIds = [item.connectionId, item.connectionId];
    expect(() => validateWorkspace(next.workspace)).toThrow("地址列表");
  });
  it("validates Kafka addresses and allows full-table Excel projects without binary packet fields", () => {
    const ws = initialWorkspace();
    const created = createProjectWorkspace(ws, "A8S Kafka", EXCEL_TEMPLATE_ID);
    const kafkaConn = {
      ...newConnection(),
      name: "Kafka 集群",
      protocol: "kafka",
      kafkaBrokers: "10.0.0.1:9092, 10.0.0.2:9092",
      kafkaTopic: "train-signals-a8s",
      kafkaProjectId: "A8S",
    };
    created.workspace.connections.push(kafkaConn);
    created.project.connectionIds = [kafkaConn.id];
    expect(connectionIssue(kafkaConn)).toBe("");
    expect(
      connectionIssue({ ...kafkaConn, kafkaBrokers: "10.0.0.1" }),
    ).toContain("端口");
    expect(connectionIssue({ ...kafkaConn, kafkaTopic: "" })).toContain(
      "Topic",
    );

    const template = created.workspace.templates.find(
      (t) => t.id === created.project.templateId,
    )!;
    template.profile = "excel-points-v1";
    template.signalTable = {
      id: "full-table-id",
      name: "全量表",
      fieldId: "unused",
      baseOffset: 35,
      endian: "be",
      payloadLength: 1,
      signalCount: 27950,
      sourceFile: "PMA8S.xlsx",
      sheet: "全量表",
      fullTable: true,
      projectCode: "PMA8S",
    };
    expect(projectReadiness(created.workspace, created.project).issues).toEqual(
      [],
    );
    expect(() => validateWorkspace(created.workspace)).not.toThrow();

    // Adding a binary TCP connection to a multi-package fullTable project reports a clear readiness issue.
    created.project.connectionIds.push(created.workspace.connections[0].id);
    expect(
      projectReadiness(created.workspace, created.project).issues.join(";"),
    ).toContain("多包全量表");
  });
});
