import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";
import {
  appendHistory,
  bytesBase64,
  base64Bytes,
  HISTORY_BUDGET,
  originalHistoryBytes,
  readHistory,
} from "./sendHistory";
import type { HistoryMeta } from "./sendHistory";
import type { NetworkEvent } from "./types";
import SendHistoryPanel from "./SendHistoryPanel";
const meta: HistoryMeta = {
  id: "run-A",
  projectId: "p",
  connectionId: "c",
  connection: "NiFi 地址",
  source: "case",
  caseName: "故障用例",
  trainNumber: "0004",
  transmitFormat: "base64-line",
};
const event = (bytes: number[], timestamp = 1000): NetworkEvent => ({
  bytes,
  timestamp,
  kind: "tx",
  connectionId: "session",
  peer: "",
  message: "",
  tx: 1,
  rx: 0,
  txBytes: bytes.length,
  rxBytes: 0,
});
describe("actual send history", () => {
  it("retains real wire bytes and decodes Base64 for original view without changing them", () => {
    const original = [0xaa, 0xab, 0xac, 0, 10, 255];
    const wire = Array.from(bytesBase64(original) + "\n", (c) =>
      c.charCodeAt(0),
    );
    const rows = appendHistory([], meta, event(wire));
    expect(originalHistoryBytes(rows[0])).toEqual(original);
    expect(base64Bytes(rows[0].wireBase64)).toEqual(wire);
    expect(rows[0].wireLength).toBe(wire.length);
    expect(readHistory(JSON.stringify(rows))).toEqual(rows);
    expect(appendHistory(rows, meta, { ...event(wire), kind: "rx" })).toBe(
      rows,
    );
  });
  it("updates the last frame within an address execution and retains separate restarts/projects", () => {
    const a = { ...meta, transmitFormat: "raw" as const };
    let rows = appendHistory([], a, event([1]));
    rows = appendHistory(rows, a, event([2], 2000), 3);
    expect(rows).toHaveLength(1);
    expect(rows[0].writes).toBe(4);
    expect(rows[0].firstTime).toBe(1000);
    expect(originalHistoryBytes(rows[0])).toEqual([2]);
    rows = appendHistory(
      rows,
      { ...a, id: "run-B", projectId: "other" },
      event([9], 2100),
    );
    expect(rows).toHaveLength(2);
    expect(appendHistory(rows, a, event([3], 500))).toBe(rows);
  });
  it("bounds count and storage while retaining complete network content", () => {
    let rows = [] as ReturnType<typeof readHistory>;
    for (let i = 0; i < 55; i++)
      rows = appendHistory(
        rows,
        { ...meta, id: String(i), transmitFormat: "raw" },
        event([i], i),
      );
    expect(rows).toHaveLength(50);
    expect(rows[0].id).toBe("54");
    const large = Array.from({ length: 800000 }, () => 255);
    rows = appendHistory(
      rows,
      { ...meta, id: "large", transmitFormat: "raw" },
      event(large, 999),
    );
    expect(originalHistoryBytes(rows[0])).toEqual(large);
    expect(JSON.stringify(rows).length * 2).toBeLessThanOrEqual(HISTORY_BUDGET);
  });
  it("keeps cumulative writes on active trains after 100 targets rotate through the last 50 rows", () => {
    const trains = Array.from({ length: 100 }, (_, i) => ({
      ...meta,
      id: "train-" + i,
      trainNumber: String(i).padStart(4, "0"),
      payload: {
        mode: "builder" as const,
        value: "",
        encoding: "utf-8",
        escape: false,
        suffix: "",
        packet: {
          fields: [],
          variables: { trainNumber: String(i) },
          sequence: 0,
        },
      },
    }));
    const live = new WeakMap();
    let rows: ReturnType<typeof readHistory> = [];
    for (let cycle = 0; cycle < 2; cycle++)
      trains.forEach((train, i) => {
        rows = appendHistory(
          rows,
          train,
          event([i], cycle * 1000 + i),
          3,
          live,
        );
      });
    expect(rows).toHaveLength(50);
    expect(rows.every((row) => row.writes === 6)).toBe(true);
    rows = appendHistory(rows, trains[0], event([0], 2500), 1, live);
    expect(rows[0]).toMatchObject({ id: "train-0", writes: 7, firstTime: 0 });
    rows = appendHistory(
      rows,
      { ...trains[0], id: "restart" },
      event([0], 2600),
      1,
      live,
    );
    expect(rows[0]).toMatchObject({
      id: "restart",
      writes: 1,
      firstTime: 2600,
    });
  });
  it("rejects corrupt storage and renders honest empty or actual-send summaries", () => {
    expect(() => readHistory("not json")).toThrow();
    expect(() =>
      readHistory(
        JSON.stringify([
          { ...meta, time: 100, writes: 1, wireLength: 5, wireBase64: "AA==" },
        ]),
      ),
    ).toThrow("长度");
    const props = {
      warning: "",
      clear: () => {},
      restore: () => {},
      exportEntry: () => {},
    };
    expect(
      renderToString(<SendHistoryPanel {...props} entries={[]} />),
    ).toContain("暂无实际发送记录");
    const rows = appendHistory([], meta, event([65, 65, 61, 61, 10]));
    const html = renderToString(<SendHistoryPanel {...props} entries={rows} />);
    expect(html).toContain("故障用例");
    expect(html).toContain("列车 0004");
    expect(html.replace(/<!-- -->/g, "")).toContain("写入 1 次");
  });
});
