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
  it("offers exactly two modes regardless of existing projects or copied templates", () => {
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
    ]);
    expect(next.workspace).toEqual(before);
    expect(() =>
      createProjectWorkspace(ws, "不能复制", ws.templates[0].id),
    ).toThrow("请选择");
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
});
