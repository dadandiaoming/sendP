import { describe, expect, it } from "vitest";
import {
  formatRate,
  packetByteSegments,
  rateMaximum,
  recordTraffic,
  trafficSamples,
} from "./workbenchChartData";
import type { TrafficHistory } from "./workbenchChartData";

describe("workbench chart data", () => {
  it("preserves actual spans, omits disabled bytes and counts the suffix separately", () => {
    const segments = packetByteSegments({
      bytes: [1, 2, 3, 4, 13, 10],
      hex: "",
      spans: [
        { id: "head", name: "包头", offset: 0, length: 1 },
        { id: "disabled", name: "禁用", offset: 1, length: 0 },
        {
          id: "group",
          name: "组",
          offset: 1,
          length: 3,
          children: [{ id: "payload", name: "子字段", offset: 0, length: 3 }],
        },
      ],
    });
    expect(
      segments.map(({ id, offset, length }) => [id, offset, length]),
    ).toEqual([
      ["head", 0, 1],
      ["group", 1, 3],
      [null, 4, 2],
    ]);
  });

  it("adds actual bytes by direction and shows only completed seconds", () => {
    const history: TrafficHistory = [];
    recordTraffic(history, { timestamp: 90_000, kind: "tx", bytes: [1, 2] });
    recordTraffic(history, { timestamp: 90_999, kind: "tx", bytes: [3] });
    recordTraffic(history, { timestamp: 90_271, kind: "rx", bytes: [4, 5] });
    recordTraffic(history, { timestamp: 91_000, kind: "rx", bytes: [6] });
    expect(trafficSamples(history, 90)).toEqual([]);
    const first = trafficSamples(history, 91);
    expect(first).toHaveLength(60);
    expect(first.at(-1)).toEqual({ second: 90, tx: 3, rx: 2 });
    expect(trafficSamples(history, 92).at(-1)).toEqual({
      second: 91,
      tx: 0,
      rx: 1,
    });
    expect(trafficSamples(history, 152)).toEqual([]);
  });

  it("does not let a late event overwrite a new second in the same slot", () => {
    const history: TrafficHistory = [];
    recordTraffic(history, { timestamp: 161_000, kind: "tx", bytes: [1] });
    recordTraffic(history, { timestamp: 100_000, kind: "tx", bytes: [2, 3] });
    expect(trafficSamples(history, 162).at(-1)).toEqual({
      second: 161,
      tx: 1,
      rx: 0,
    });
    expect(rateMaximum([{ second: 1, tx: 1200, rx: 0 }])).toBe(2000);
    expect(formatRate(0.5)).toBe("0.5 B/s");
  });
});
