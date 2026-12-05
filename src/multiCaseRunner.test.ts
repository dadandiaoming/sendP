import { describe, expect, it, vi } from "vitest";
import { MultiCaseRunner } from "./multiCaseRunner";
import type { CaseInvoke } from "./caseRunner";
import { caseKey, caseSignals, newCase, newProject } from "./projectModel";
import { initialWorkspace, newConnection } from "./types";
import type { NetworkEvent, Packet } from "./types";

const packet: Packet = { bytes: [1], hex: "01", spans: [] };
const flush = async () => {
  await Promise.resolve();
  await Promise.resolve();
};
function setup() {
  const ws = initialWorkspace();
  const project = newProject(ws);
  const connections = [ws.connections[0], newConnection()];
  connections.forEach((c, i) => {
    c.name = `目标 ${i + 1}`;
    c.reconnect = false;
  });
  project.connectionIds = connections.map((c) => c.id);
  const item = {
    ...newCase(project),
    connectionIds: [...project.connectionIds],
  };
  const template = ws.templates[0];
  const definitions = caseSignals(template, []);
  const invoke = vi.fn(
    async (command: string, _args?: Record<string, unknown>) =>
      command === "build_packet" ? packet : undefined,
  );
  const runner = new MultiCaseRunner(invoke as CaseInvoke);
  runner.ready = true;
  const key = caseKey(project.id, item.id);
  const start = () =>
    runner.start(project.id, item, template, connections, definitions);
  function event(
    index: number,
    kind: string,
    extra: Partial<NetworkEvent> = {},
  ) {
    const target = runner.runs[key].targets![index];
    runner.receive({
      connectionId: target.id,
      kind,
      bytes: [],
      peer: "",
      message: kind,
      timestamp: Date.now(),
      tx: 0,
      rx: 0,
      txBytes: 0,
      rxBytes: 0,
      ...extra,
    });
  }
  return {
    ws,
    project,
    connections,
    item,
    template,
    definitions,
    runner,
    invoke,
    key,
    start,
    event,
  };
}
describe("multi-address case execution", () => {
  it("creates independent sessions and only launches each target after its own connected event", async () => {
    const s = setup();
    await s.start();
    expect(s.runner.runs[s.key].targets).toHaveLength(2);
    const targets = s.runner.runs[s.key].targets!;
    expect(targets[0].id).not.toBe(targets[1].id);
    s.event(0, "connected");
    s.event(0, "peer-open");
    await flush();
    expect(
      s.invoke.mock.calls.filter((c) => c[0] === "start_job"),
    ).toHaveLength(1);
    s.event(1, "connected");
    s.event(1, "job-start");
    await flush();
    expect(
      s.invoke.mock.calls.filter((c) => c[0] === "start_job"),
    ).toHaveLength(2);
    expect(s.runner.runs[s.key].status).toBe("running");
  });
  it("sums counters and traffic while retaining the actual value frame separately for each target", async () => {
    const s = setup();
    await s.start();
    const time = 180000;
    s.event(0, "tx", {
      timestamp: time,
      tx: 2,
      txBytes: 40,
      bytes: [11],
      spans: [],
    });
    s.event(1, "tx", {
      timestamp: time + 10,
      tx: 3,
      txBytes: 60,
      bytes: [22],
      spans: [],
    });
    const run = s.runner.runs[s.key];
    expect(run.tx).toBe(5);
    expect(run.txBytes).toBe(100);
    expect(run.lastBytes).toEqual([22]);
    expect(run.targets![0].lastBytes).toEqual([11]);
    expect(run.targets![1].lastBytes).toEqual([22]);
    expect(run.traffic.filter(Boolean)[0]?.tx).toBe(2);
  });
  it("does not stop a healthy target when another fails and records partial failure after completion", async () => {
    const s = setup();
    await s.start();
    s.event(0, "connected");
    s.event(0, "job-start");
    s.event(1, "error", { message: "拒绝连接" });
    await flush();
    expect(s.runner.runs[s.key].status).toBe("running");
    expect(s.runner.runs[s.key].message).toContain("1 个失败");
    expect(s.runner.runs[s.key].targets![0].status).toBe("running");
    s.event(0, "job-stop");
    s.event(1, "closed");
    expect(s.runner.runs[s.key].status).toBe("failed");
  });
  it("stops every selected target and ignores events from a previous execution", async () => {
    const s = setup();
    await s.start();
    const oldId = s.runner.runs[s.key].targets![0].id;
    await s.runner.stop(s.key);
    expect(s.runner.runs[s.key].status).toBe("stopped");
    expect(
      s.runner.runs[s.key].targets!.every((t) => t.status === "stopped"),
    ).toBe(true);
    await s.start();
    s.event(0, "error", { connectionId: oldId });
    expect(s.runner.runs[s.key].targets![0].status).toBe("starting");
  });
  it("cancels during the first validation and never opens the remaining addresses", async () => {
    const s = setup();
    let resolve!: (p: Packet) => void;
    s.invoke.mockImplementationOnce(
      () =>
        new Promise<Packet>((done) => {
          resolve = done;
        }),
    );
    const starting = s.start();
    await s.runner.stop(s.key);
    resolve(packet);
    await starting;
    expect(s.runner.runs[s.key].status).toBe("stopped");
    expect(s.invoke.mock.calls.some((c) => c[0] === "open_connection")).toBe(
      false,
    );
  });
  it("rejects missing or duplicated addresses before opening any session", async () => {
    const s = setup();
    s.item.connectionIds = [];
    await expect(s.start()).rejects.toThrow("至少一个");
    s.item.connectionIds = [s.connections[0].id, s.connections[0].id];
    await expect(s.start()).rejects.toThrow();
    expect(s.invoke).not.toHaveBeenCalled();
  });
});
