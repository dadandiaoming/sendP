import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  decodeNifiInput,
  parseFrameSerialIds,
  parseNifiFrames,
  parseNifiSources,
  parseVids,
  queryNifiBatch,
  queryNifiSignals,
} from "./nifiDecoder";
import type { Pma8tSignal } from "./pma8tSignals";

function packet(frameSerialId = 0, payloadLength = 32) {
  const bytes = new Uint8Array(payloadLength + 40);
  bytes.set([0xaa, 0xab, 0xac, 0, 0, 0x32]);
  bytes.set(new TextEncoder().encode("000A8S"), 6);
  bytes.set([0, 0, 48, 48, 49, 53], 12);
  bytes[23] = frameSerialId;
  bytes[24] = 12;
  bytes.set([26, 12, 28, 13, 58, 55, 7, 38], 25);
  bytes[33] = payloadLength >> 8;
  bytes[34] = payloadLength & 255;
  bytes.set([0xba, 0xbb, 0xbc], bytes.length - 3);
  return bytes;
}
function signal(id: string, overrides: Partial<Pma8tSignal> = {}): Pma8tSignal {
  return {
    id,
    row: 2,
    name: id,
    kind: "UNSIGNED16",
    offset: 35,
    bit: 0,
    system: "test",
    car: "1",
    port: "",
    description: "",
    note: "",
    packageId: "1",
    projectCode: "A8S",
    ...overrides,
  };
}
const concat = (...bytes: Uint8Array[]) =>
  Uint8Array.from(bytes.flatMap((b) => Array.from(b)));
const base64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));

describe("NiFi original packets and batch VID queries", () => {
  it("reads protocol time, ASCII zero-padded project, train, frameSerialId, packageId (frameSerialId + 1) and payload length", () => {
    const [frame] = parseNifiFrames(packet());
    expect(frame).toMatchObject({
      timestamp: "2026-12-28 13:58:55.738",
      projectCode: "000A8S",
      train: "0015",
      frameSerialId: 0,
      packageId: 1,
      totalPackages: 12,
      payloadLength: 32,
    });
    expect(queryNifiSignals(frame, [signal("VID")], ["VID"])[0].status).toBe(
      "ok",
    );
    const unsegmented = packet(10);
    unsegmented[24] = 0;
    expect(parseNifiFrames(unsegmented)[0]).toMatchObject({
      frameSerialId: 10,
      packageId: 11,
      totalPackages: 0,
    });
  });
  it("decodes each VID independently and never reads another package's bytes at the same offset", () => {
    const bytes = packet();
    bytes.set([0xa0, 0x58], 35);
    const rows = queryNifiSignals(
      parseNifiFrames(bytes)[0],
      [signal("present"), signal("other", { packageId: "2" })],
      ["present", "other", "unknown"],
    );
    expect(rows[0]).toMatchObject({
      status: "ok",
      value: "41048",
      offset: 35,
      width: 2,
      hex: "A0 58",
      timestamp: "2026-12-28 13:58:55.738",
    });
    expect(rows[1].status).toBe("absent");
    expect(rows[1].value).toBeUndefined();
    expect(rows[1].message).toContain("这个信号不在这个包里面");
    expect(rows[2].status).toBe("unknown");
  });
  it("preserves each file name, full path, frame serial number, package ID and original packet time", () => {
    const first = packet(0),
      second = packet(1);
    first[35] = 1;
    second[35] = 2;
    second[30] = 56;
    const sources = parseNifiSources([
      { name: "batch.zip/a/raw", bytes: concat(first, second) },
      { name: "batch.zip/b/raw", bytes: first },
      { name: "batch.zip/broken", bytes: new Uint8Array([1, 2, 3]) },
      {
        name: "batch.zip/crc-error",
        bytes: new Uint8Array(),
        error: "解压失败",
      },
    ]);
    const results = queryNifiBatch(
      sources,
      [signal("A"), signal("B", { packageId: "2" })],
      ["A", "B"],
    );
    expect(results).toHaveLength(6);
    expect(results.filter((r) => r.status === "ok")).toMatchObject([
      {
        vid: "A",
        fileName: "batch.zip/a/raw",
        frameIndex: 0,
        frameSerialId: 0,
        packageId: 1,
        value: "256",
      },
      {
        vid: "B",
        fileName: "batch.zip/a/raw",
        frameIndex: 1,
        frameSerialId: 1,
        packageId: 2,
        value: "512",
        timestamp: "2026-12-28 13:58:56.738",
      },
      {
        vid: "A",
        fileName: "batch.zip/b/raw",
        frameIndex: 0,
        frameSerialId: 0,
        packageId: 1,
      },
    ]);
    expect(sources[2].error).toBeTruthy();
    expect(sources[3].error).toBe("解压失败");
    expect(sources[0].frames[1].fileOffset).toBe(first.length);
  });
  it("supports binary, whitespace HEX and independently padded Base64 lines", () => {
    const bytes = packet(0, 1);
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(
      " \n",
    );
    expect(decodeNifiInput(new TextEncoder().encode(hex))).toEqual(bytes);
    expect(
      decodeNifiInput(
        new TextEncoder().encode(`${base64(bytes)}\r\n${base64(bytes)}\n`),
      ),
    ).toEqual(concat(bytes, bytes));
    expect(decodeNifiInput(bytes)).toEqual(bytes);
    expect(() =>
      decodeNifiInput(new TextEncoder().encode("AA zz"), "hex"),
    ).toThrow();
    expect(() =>
      decodeNifiInput(new TextEncoder().encode("Zh=="), "base64"),
    ).toThrow();
  });
  it("uses declared lengths even when payload includes packet head and tail sequences", () => {
    const bytes = packet();
    bytes.set([0xaa, 0xab, 0xac, 0xba, 0xbb, 0xbc], 35);
    expect(parseNifiFrames(concat(bytes, packet(2)))).toHaveLength(2);
    expect(() => parseNifiFrames(bytes.slice(0, -1))).toThrow("截断");
    const badTail = bytes.slice();
    badTail[badTail.length - 1] = 0;
    expect(() => parseNifiFrames(badTail)).toThrow("包尾");
    expect(() => parseNifiFrames(concat(bytes, new Uint8Array([1])))).toThrow(
      "不完整",
    );
  });
  it("rejects reading CRC/tail as signal data and keeps true zero values", () => {
    const [frame] = parseNifiFrames(packet(0, 1));
    const results = queryNifiSignals(
      frame,
      [signal("valid", { kind: "UNSIGNED8" }), signal("overrun")],
      ["valid", "overrun"],
    );
    expect(results[0]).toMatchObject({ status: "ok", value: "0" });
    expect(results[1].status).toBe("invalid");
  });
  it("supports boolean bits, signed values, both byte orders, floats and exact 64-bit integers", () => {
    const bytes = packet(0, 32),
      view = new DataView(bytes.buffer);
    bytes[35] = 0x80;
    view.setInt16(36, -123, true);
    view.setFloat32(38, 1.25);
    view.setBigUint64(42, 18446744073709551615n);
    const signals = [
      signal("bit", { kind: "BOOLEAN1", bit: 7 }),
      signal("signed", { kind: "INTEGER16", offset: 36, endian: "le" }),
      signal("float", { kind: "REAL32", offset: 38 }),
      signal("wide", { kind: "UNSIGNED64", offset: 42 }),
    ];
    const rows = queryNifiSignals(
      parseNifiFrames(bytes)[0],
      signals,
      signals.map((s) => s.id),
    );
    expect(rows.map((r) => r.value)).toEqual([
      "1",
      "-123",
      "1.25",
      "18446744073709551615",
    ]);
  });
  it("reports ambiguous definitions, project mismatch and missing package metadata", () => {
    const frame = parseNifiFrames(packet())[0];
    expect(
      queryNifiSignals(frame, [signal("A"), signal("A")], ["A"])[0].status,
    ).toBe("ambiguous");
    expect(
      queryNifiSignals(frame, [signal("A", { projectCode: "OTHER" })], ["A"])[0]
        .status,
    ).toBe("absent");
    expect(
      queryNifiSignals(frame, [signal("A", { packageId: undefined })], ["A"])[0]
        .status,
    ).toBe("invalid");
  });
  it("never replaces invalid calendar time with the computer/import time", () => {
    const bytes = packet();
    bytes[26] = 2;
    bytes[27] = 30;
    const frame = parseNifiFrames(bytes)[0];
    expect(frame.timestamp).toBe("—");
    expect(frame.timeError).toBeTruthy();
    expect(queryNifiSignals(frame, [signal("A")], ["A"])[0]).toMatchObject({
      value: "0",
      timestamp: "—",
      message: "报文时间字段无效",
    });
  });
  it("normalizes batch VID separators, retains text precision and bounds batch size", () => {
    expect(
      parseVids(" 30000106350,30000106350\n9007199254740993，B；C、D "),
    ).toEqual(["30000106350", "9007199254740993", "B", "C", "D"]);
    expect(() =>
      parseVids(Array.from({ length: 1001 }, (_, i) => String(i)).join(",")),
    ).toThrow("1000");
  });
  it("parses optional single or multiple frame serial numbers in 0–255", () => {
    expect(parseFrameSerialIds("   ")).toBeUndefined();
    expect(parseFrameSerialIds("0")).toEqual([0]);
    expect(parseFrameSerialIds("0, 1，2；0 11、255")).toEqual([
      0, 1, 2, 11, 255,
    ]);
    expect(() => parseFrameSerialIds("-1")).toThrow("0–255");
    expect(() => parseFrameSerialIds("256")).toThrow("0–255");
    expect(() => parseFrameSerialIds("1.5")).toThrow("0–255");
    expect(() => parseFrameSerialIds("abc")).toThrow("0–255");
  });
  it.runIf(
    !!process.env.SENDP_NIFI_SAMPLE && !!process.env.SENDP_NIFI_CATALOG_JSON,
  )(
    "verifies the supplied real NiFi packet against the supplied full workbook",
    () => {
      const bytes = new Uint8Array(
        readFileSync(process.env.SENDP_NIFI_SAMPLE!),
      );
      const signals = JSON.parse(
        readFileSync(process.env.SENDP_NIFI_CATALOG_JSON!, "utf8"),
      ) as Pma8tSignal[];
      const [frame] = parseNifiFrames(bytes);
      expect(frame).toMatchObject({
        timestamp: "2026-12-28 13:58:55.738",
        frameSerialId: 1,
        packageId: 2,
        totalPackages: 12,
        payloadLength: 1152,
      });
      const rows = queryNifiSignals(frame, signals, [
        "30000200350",
        "30000106350",
      ]);
      expect(rows[0].status).toBe("ok");
      expect(rows[1].status).toBe("absent");
    },
  );
});
