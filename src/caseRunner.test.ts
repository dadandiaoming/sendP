import { describe, expect, it, vi } from "vitest";
import { CaseRunner, isCaseActive } from "./caseRunner";
import type { CaseInvoke } from "./caseRunner";
import { caseKey, caseSignals, newCase, newProject } from "./projectModel";
import { initialWorkspace } from "./types";
import type { NetworkEvent, Packet } from "./types";

const packet: Packet = { bytes: [1, 2], hex: "01 02", spans: [] };
const flush = async () => {
  await Promise.resolve();
  await Promise.resolve();
};
function setup() {
  const ws = initialWorkspace();
  const project = newProject(ws);
  const item = newCase(project);
  const template = ws.templates[0];
  const connection = ws.connections[0];
  connection.reconnect = false;
  const invoke = vi.fn(async (command: string) =>
    command === "build_packet" ? packet : undefined,
  );
  const runner = new CaseRunner(invoke as CaseInvoke);
  runner.ready = true;
  const start = () =>
    runner.start(
      project.id,
      item,
      template,
      connection,
      caseSignals(template, []),
    );
  const key = caseKey(project.id, item.id);
  const event = (kind: string, extra: Partial<NetworkEvent> = {}) =>
    runner.receive({
      connectionId: runner.runs[key].id,
      kind,
      peer: "",
      message: kind,
      bytes: [],
      timestamp: Date.now(),
      tx: 0,
      rx: 0,
      txBytes: 0,
      rxBytes: 0,
      ...extra,
    });
  return {
    runner,
    invoke,
    start,
    key,
    event,
    project,
    item,
    template,
    connection,
  };
}

describe("case execution lifecycle", () => {
  it("snapshots overridden template variables for the entire run", async () => {
    const s = setup();
    s.item.variables = { message: "开始时的值", carriage: "8" };
    await s.start();
    s.item.variables.message = "后来的修改";
    s.template.variables.message = "新的模板默认值";
    s.event("connected");
    await flush();
    expect(s.runner.runs[s.key].payload?.packet.variables.message).toBe(
      "开始时的值",
    );
    expect(s.runner.runs[s.key].payload?.packet.variables.carriage).toBe("8");
    expect(s.runner.runs[s.key].item.variables?.message).toBe("开始时的值");
    await s.runner.stop(s.key);
  });
  it("sends JSON without building a binary template and retains bounded text TX/RX messages", async () => {
    const s = setup();
    s.connection.protocol = "websocket";
    s.connection.websocketUrl = "ws://127.0.0.1:8080/events";
    s.item.jsonText = '{"value":1}';
    await s.start();
    expect(s.invoke.mock.calls.some((call) => call[0] === "build_packet")).toBe(
      false,
    );
    s.event("connected");
    await flush();
    expect(s.invoke.mock.calls.some((call) => call[0] === "start_job")).toBe(
      true,
    );
    const bytes = Array.from(new TextEncoder().encode(s.item.jsonText));
    s.event("tx", { bytes, tx: 1, txBytes: bytes.length });
    s.event("rx", { bytes, rx: 1, rxBytes: bytes.length });
    expect(
      s.runner.runs[s.key].messages?.map((message) => message.kind),
    ).toEqual(["tx", "rx"]);
    expect(s.runner.runs[s.key].lastBytes).toEqual(bytes);
    for (let i = 0; i < 25; i++) s.event("rx", { bytes });
    expect(s.runner.runs[s.key].messages).toHaveLength(20);
    await s.runner.stop(s.key);
    expect(s.runner.runs[s.key].status).toBe("stopped");
  });
  it("rejects invalid JSON and binary WebSocket cases before opening any connection", async () => {
    const s = setup();
    s.connection.protocol = "websocket";
    await expect(s.start()).rejects.toThrow("JSON");
    s.item.jsonText = "{bad}";
    await expect(s.start()).rejects.toThrow("JSON");
    expect(s.invoke).not.toHaveBeenCalled();
  });
  it("captures a case-specific vehicle in the run payload and keeps it stable after edits", async () => {
    const s = setup();
    s.template.variables.trainNumber = "0001";
    s.template.fields[0].value = "${trainNumber}";
    s.item.trainNumber = "4";
    await s.start();
    const run = s.runner.runs[s.key];
    expect(run.payload?.packet.variables.trainNumber).toBe("0004");
    s.item.trainNumber = "8";
    s.template.variables.trainNumber = "9";
    expect(run.payload?.packet.variables.trainNumber).toBe("0004");
  });

  it("starts only after connected, launches once, and retains completed status after connection close", async () => {
    const s = setup();
    await s.start();
    expect(s.invoke.mock.calls.map((c) => c[0])).toEqual([
      "build_packet",
      "open_connection",
    ]);
    s.event("connected");
    s.event("peer-open");
    await flush();
    expect(
      s.invoke.mock.calls.filter((c) => c[0] === "start_job"),
    ).toHaveLength(1);
    s.event("job-start");
    expect(s.runner.runs[s.key].status).toBe("running");
    s.event("job-stop");
    s.event("closed");
    await flush();
    expect(s.runner.runs[s.key].status).toBe("completed");
    expect(isCaseActive(s.runner.runs[s.key])).toBe(false);
  });
  it("waits for the first TCP server peer and keeps other cases independent", async () => {
    const s = setup();
    s.connection.protocol = "tcp-server";
    await s.start();
    s.event("listening");
    expect(s.runner.runs[s.key].status).toBe("waiting");
    expect(s.invoke.mock.calls.some((c) => c[0] === "start_job")).toBe(false);
    const other = newCase(s.project);
    await s.runner.start(
      s.project.id,
      other,
      s.template,
      s.connection,
      caseSignals(s.template, []),
    );
    const otherRun = s.runner.runs[caseKey(s.project.id, other.id)];
    expect(otherRun.id).not.toBe(s.runner.runs[s.key].id);
    s.event("peer-open");
    s.event("job-start");
    expect(otherRun.status).toBe("starting");
  });
  it("does not open or send when stopped during asynchronous packet validation", async () => {
    const s = setup();
    let resolve!: (value: Packet) => void;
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
    expect(
      s.invoke.mock.calls.some((c) =>
        ["open_connection", "start_job"].includes(c[0]),
      ),
    ).toBe(false);
  });
  it("ignores late events from previous run IDs and preserves failure after job-stop", async () => {
    const s = setup();
    await s.start();
    const oldId = s.runner.runs[s.key].id;
    s.event("error", { message: "拒绝连接" });
    s.event("job-stop");
    s.event("closed");
    expect(s.runner.runs[s.key].status).toBe("failed");
    await s.start();
    const current = s.runner.runs[s.key];
    s.event("error", { connectionId: oldId });
    expect(current.status).toBe("starting");
    expect(current.errors).toBe(0);
    expect(current.id).not.toBe(oldId);
  });

  it("decodes the original packet while keeping Base64 wire traffic totals", async () => {
    const s = setup();
    await s.start();
    const run = s.runner.runs[s.key];
    const spans = [{ id: "data", name: "数据", offset: 0, length: 2 }];
    s.event("tx", {
      bytes: [65, 81, 73, 61, 10],
      packetBytes: [1, 2],
      spans,
      tx: 1,
      txBytes: 5,
    });
    expect(run.txBytes).toBe(5);
    expect(run.lastBytes).toEqual([1, 2]);
    expect(run.packet?.bytes).toEqual([1, 2]);
    expect([...run.signalHistory.frames[0].bytes]).toEqual([1, 2]);
  });
  it("retains actual spans with the last structured TX and does not decode automatic replies as case signals", async () => {
    const s = setup();
    await s.start();
    s.event("connected");
    const spans = [{ id: "data", name: "数据", offset: 3, length: 2 }];
    s.event("tx", { bytes: [0, 0, 0, 1, 2], spans, tx: 1, txBytes: 5 });
    s.event("tx", { bytes: [0xaa], tx: 2, txBytes: 6 });
    const run = s.runner.runs[s.key];
    expect(run.lastBytes).toEqual([0, 0, 0, 1, 2]);
    expect(run.packet?.spans).toEqual(spans);
    expect(run.tx).toBe(2);
    for (let i = 0; i < 120; i++) s.event("rx");
    expect(run.events.every((e) => e.kind !== "tx" && e.kind !== "rx")).toBe(
      true,
    );
    expect(run.tx).toBe(2);
    for (let i = 0; i < 120; i++) s.event("reconnecting");
    expect(run.events).toHaveLength(100);
  });
  it("locks the run snapshot and allows reconnect before the first job, then fails job errors", async () => {
    const s = setup();
    s.connection.reconnect = true;
    await s.start();
    s.item.name = "下一次配置";
    s.item.intervalMs = 999;
    expect(s.runner.runs[s.key].item.intervalMs).toBe(500);
    s.event("error");
    expect(s.runner.runs[s.key].status).toBe("starting");
    s.event("connected");
    await flush();
    s.event("error");
    const job = s.invoke.mock.calls.find(
      (c) => c[0] === "start_job",
    ) as unknown as [string, { request: { intervalMs: number } }];
    expect(job[1].request.intervalMs).toBe(500);
    expect(s.runner.runs[s.key].status).toBe("failed");
    expect(s.runner.runs[s.key].errors).toBe(2);
  });
});
