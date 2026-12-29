import { it, expect, vi, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { validateWorkspace, initialWorkspace, loadWorkspace } from "./types";
function storage(raw: string) {
  const values = new Map([["sendp.workspace.v1", raw]]);
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  });
  return values;
}
afterEach(() => vi.unstubAllGlobals());
it("loads an incomplete point-table draft without losing any projects or changing the original storage", () => {
  const ws = initialWorkspace();
  const t = ws.templates[0];
  t.mode = "excel";
  t.signalTable = {
    id: "points",
    name: "点表",
    fieldId: "missing-payload",
    baseOffset: 35,
    endian: "be",
    payloadLength: 1,
    signalCount: 1,
    sourceFile: "points.xlsx",
    sheet: "全量表",
  };
  const raw = JSON.stringify(ws),
    values = storage(raw);
  expect(() => validateWorkspace(ws)).toThrow("点表载荷字段不存在");
  const loaded = loadWorkspace();
  expect(loaded.warning).toBe("");
  expect(loaded.workspace).toEqual(ws);
  expect(values.get("sendp.workspace.v1")).toBe(raw);
  expect(values.get("sendp.workspace.v1.backup-before-load")).toBe(raw);
});
it("protects unreadable original data and provides the actual error", () => {
  const raw = '{"version":1,"projects":[{"name":"important"}]}',
    values = storage(raw);
  const loaded = loadWorkspace();
  expect(loaded.warning).toContain("暂停自动保存");
  expect(loaded.warning).toContain("工作区格式无效");
  expect(values.get("sendp.workspace.v1")).toBe(raw);
});
it.runIf(!!process.env.SENDP_RECOVERY_INPUT)(
  "recovers the actual preserved workspace and validates the restored payload",
  () => {
    const raw = readFileSync(process.env.SENDP_RECOVERY_INPUT!, "utf8"),
      original = JSON.parse(raw);
    storage(raw);
    const loaded = loadWorkspace();
    expect(loaded.warning).toBe("");
    expect(loaded.workspace.projects).toEqual(original.projects);
    expect(loaded.workspace.connections).toEqual(original.connections);
    expect(loaded.workspace.templates).toEqual(original.templates);
    const repaired = JSON.parse(
      readFileSync(
        process.env.SENDP_RECOVERY_INPUT!.replace(
          "workspace-original.json",
          "workspace-repaired.json",
        ),
        "utf8",
      ),
    );
    expect(() => validateWorkspace(repaired)).not.toThrow();
    expect(repaired.projects).toEqual(original.projects);
    expect(repaired.connections).toEqual(original.connections);
  },
);
