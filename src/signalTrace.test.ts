import { describe, expect, it } from "vitest";
import { CaseRunner } from "./caseRunner";
import type { CaseInvoke } from "./caseRunner";
import { caseKey, caseSignals, newCase, newProject } from "./projectModel";
import { field, initialWorkspace } from "./types";
import {
  decodeSignalTrace,
  newSignalHistory,
  SignalTracePool,
  traceDomain,
  traceGapMs,
  traceSegments,
} from "./signalTrace";
import type { NetworkEvent } from "./types";

const event = (
  timestamp: number,
  value = 1,
): Pick<NetworkEvent, "kind" | "timestamp" | "bytes" | "spans"> => ({
  kind: "tx",
  timestamp,
  bytes: [0, value],
  spans: [{ id: "value", name: "数值", offset: 0, length: 2 }],
});
describe("actual TX trace retention and decoding", () => {
  it("records structured sends only, keeps the latest sample per bucket, and rejects late samples", () => {
    const pool = new SignalTracePool();
    const history = newSignalHistory();
    pool.record(history, { ...event(1000), kind: "rx" });
    pool.record(history, { ...event(1000), spans: undefined });
    expect(history.frames).toHaveLength(0);
    pool.record(history, event(1000, 2));
    pool.record(history, event(1099, 3));
    pool.record(history, event(1100, 4));
    pool.record(history, event(1050, 9));
    expect(history.frames.map((f) => f.timestamp)).toEqual([1099, 1100]);
    expect([...history.frames[0].bytes]).toEqual([0, 3]);
  });
  it("owns the sampled bytes and bounds both retention time and frame count", () => {
    const pool = new SignalTracePool();
    const history = newSignalHistory();
    const source = event(0);
    pool.record(history, source);
    source.bytes[1] = 99;
    expect(history.frames[0].bytes[1]).toBe(1);
    for (let i = 1; i <= 700; i++) pool.record(history, event(i * 100));
    expect(history.frames).toHaveLength(600);
    expect(
      history.frames.at(-1)!.timestamp - history.frames[0].timestamp,
    ).toBeLessThanOrEqual(60000);
  });
  it("enforces a shared memory budget across addresses and clears a restarted stream", () => {
    const pool = new SignalTracePool(400);
    const a = newSignalHistory(),
      b = newSignalHistory();
    pool.record(a, event(1000));
    pool.record(b, event(1100));
    pool.record(b, event(1200));
    expect(pool.bytesUsed).toBeLessThanOrEqual(400);
    expect(a.frames).toHaveLength(0);
    expect(a.truncated).toBe(true);
    pool.clear(b);
    expect(pool.bytesUsed).toBe(0);
    expect(b.frames).toHaveLength(0);
  });
  it("uses each frame's real span, preserves boolean bits, and does not silently round uint64 values", () => {
    const ws = initialWorkspace();
    const t = ws.templates[0];
    const value = { ...field("数值", "u16", "0"), id: "value", endian: "be" };
    t.fields = [value];
    const signal = caseSignals(t, [])[0];
    const pool = new SignalTracePool(),
      history = newSignalHistory();
    pool.record(history, event(1000, 12));
    pool.record(history, {
      ...event(1500),
      bytes: [9, 0x12, 0x34],
      spans: [{ id: "value", name: "数值", offset: 1, length: 2 }],
    });
    expect(decodeSignalTrace(history, signal).map((p) => p.value)).toEqual([
      12, 4660,
    ]);
    const boolean = {
      ...signal,
      key: "pma:1",
      kind: "BOOLEAN1",
      pma: {
        id: "bit",
        row: 1,
        name: "开关",
        description: "",
        note: "",
        kind: "BOOLEAN1",
        system: "",
        car: "",
        port: "",
        offset: 35,
        bit: 2,
      },
    };
    const bits = newSignalHistory();
    pool.record(bits, {
      ...event(2000),
      bytes: [4],
      spans: [{ id: "payload", name: "载荷", offset: 0, length: 1 }],
    });
    expect(decodeSignalTrace(bits, boolean)[0].value).toBe(1);
    const wide = { ...signal, kind: "u64", field: { ...value, kind: "u64" } };
    const large = newSignalHistory();
    pool.record(large, {
      ...event(3000),
      bytes: new Array(8).fill(255),
      spans: [{ id: "value", name: "大数", offset: 0, length: 8 }],
    });
    expect(decodeSignalTrace(large, wide)[0]).toMatchObject({
      display: "18446744073709551615",
      value: null,
    });
  });
  it.each([0, 1])(
    "connects regular slow samples at %i and breaks at a pause",
    (value) => {
      const points = [0, 3000, 4590, 6250, 7900, 9580, 18000].map(
        (timestamp) => ({
          timestamp,
          value,
          display: String(value),
        }),
      );
      const segments = traceSegments(points, traceGapMs(points, 500));
      expect(segments.map((segment) => segment.length)).toEqual([6, 1]);
    },
  );
  it("breaks lines at missing values or long gaps and produces finite domains for extreme floats", () => {
    const points = [
      { timestamp: 0, value: 1, display: "1" },
      { timestamp: 500, value: null, display: "未输出" },
      { timestamp: 1000, value: 2, display: "2" },
      { timestamp: 9000, value: 3, display: "3" },
    ];
    expect(
      traceSegments(points, traceGapMs(points, 500)).map((s) => s.length),
    ).toEqual([1, 1, 1]);
    const domain = traceDomain(
      [
        { timestamp: 1, value: -Number.MAX_VALUE, display: "" },
        { timestamp: 2, value: Number.MAX_VALUE, display: "" },
      ],
      false,
    );
    expect(Number.isFinite(domain.min) && Number.isFinite(domain.max)).toBe(
      true,
    );
    expect(domain.max).toBeGreaterThan(domain.min);
    expect(traceDomain(points, true)).toEqual({ min: 0, max: 1 });
  });
  it("retains samples from the native event path before selection and resets them on restart", async () => {
    const ws = initialWorkspace();
    const project = newProject(ws),
      item = newCase(project);
    const template = ws.templates[0];
    const runner = new CaseRunner((async () => ({
      bytes: [],
      hex: "",
      spans: [],
    })) as CaseInvoke);
    runner.ready = true;
    const start = () =>
      runner.start(
        project.id,
        item,
        template,
        ws.connections[0],
        caseSignals(template, []),
      );
    await start();
    const key = caseKey(project.id, item.id),
      run = runner.runs[key];
    runner.receive({
      ...event(1000, 42),
      connectionId: run.id,
      peer: "",
      message: "",
      timestamp: 1000,
      tx: 1,
      rx: 0,
      txBytes: 2,
      rxBytes: 0,
    } as NetworkEvent);
    expect(run.signalHistory.frames).toHaveLength(1);
    await runner.stop(key);
    await start();
    expect(runner.runs[key].signalHistory.frames).toHaveLength(0);
    expect(run.signalHistory.frames).toHaveLength(0);
  });
});
