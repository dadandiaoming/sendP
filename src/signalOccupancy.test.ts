import { describe, expect, it } from "vitest";
import {
  buildSignalByteMap,
  signalOwners,
  signalPosition,
} from "./signalOccupancy";
import type { PointTable } from "./pointTables";
import type { Pma8tSignal } from "./pma8tSignals";

function signal(
  id: string,
  kind: string,
  offset: number,
  bit = 0,
): Pma8tSignal {
  return {
    id,
    kind,
    offset,
    bit,
    row: 2,
    name: id,
    description: "",
    system: "",
    car: "",
    port: "",
    note: "",
  };
}
function table(
  signals: Pma8tSignal[],
  baseOffset = 35,
  payloadLength = 64,
): PointTable {
  return {
    source: {
      id: "test",
      name: "test",
      fieldId: "payload",
      baseOffset,
      payloadLength,
      signalCount: signals.length,
      endian: "be",
      sourceFile: "test.xlsx",
      sheet: "sheet",
    },
    signals,
    defaultPayloadHex: "00 ".repeat(payloadLength).trim(),
  };
}
describe("Excel signal byte / bit occupancy", () => {
  it.each([
    "UNSIGNED8",
    "UNSIGNED16",
    "UNSIGNED32",
    "INTEGER8",
    "INTEGER16",
    "INTEGER32",
    "UNSIGNED64",
    "INTEGER64",
    "REAL32",
    "REAL64",
  ])(
    "marks every bit of %s across its full byte range, ignoring numeric bit offset",
    (kind) => {
      const s = signal("number", kind, 35, 3);
      const width = Number(kind.match(/\d+/)![0]) / 8;
      const map = buildSignalByteMap(table([s]));
      expect(map.occupiedBits).toBe(width * 8);
      for (let byte = 35; byte < 35 + width; byte++)
        for (let bit = 0; bit < 8; bit++)
          expect(signalOwners(map, byte, bit)).toEqual([s]);
      expect(signalOwners(map, 35 + width)).toEqual([]);
      expect(map.conflicts).toEqual([]);
    },
  );
  it("keeps BOOLEAN1 at its configured bit, allows separate bits in a byte, and detects duplicates", () => {
    const a = signal("a", "BOOLEAN1", 35, 0),
      b = signal("b", "BOOLEAN1", 35, 7),
      c = signal("c", "BOOLEAN1", 35, 7);
    const map = buildSignalByteMap(table([a, b, c]));
    expect(signalOwners(map, 35, 0)).toEqual([a]);
    expect(signalOwners(map, 35, 7)).toEqual([b, c]);
    expect(signalOwners(map, 35, 1)).toEqual([]);
    expect(map.occupiedBits).toBe(2);
    expect(map.conflictBits).toBe(1);
    expect(map.conflicts).toEqual([35]);
    expect(signalPosition(b)).toBe("字节 35 / bit 7");
  });
  it("detects partial multi-byte overlaps and integer/boolean overlaps without counting pairs twice", () => {
    const a = signal("a", "UNSIGNED32", 35),
      b = signal("b", "INTEGER16", 37),
      c = signal("c", "BOOLEAN1", 38, 3);
    const map = buildSignalByteMap(table([a, b, c]));
    expect(map.occupiedBits).toBe(32);
    expect(map.conflictBits).toBe(16);
    expect(map.conflicts).toEqual([37, 38]);
    expect(signalOwners(map, 38, 3)).toEqual([a, b, c]);
    expect(signalPosition(a)).toBe("字节 35–38 · 4 B");
  });
  it("uses point-table coordinates unchanged and leaves gaps and trailing bytes free", () => {
    const s = signal("first", "UNSIGNED8", 100),
      last = signal("last", "BOOLEAN1", 119, 2);
    const map = buildSignalByteMap(table([s, last], 100, 20));
    expect(signalOwners(map, 100)).toEqual([s]);
    expect(signalOwners(map, 135)).toEqual([]);
    expect(signalOwners(map, 101)).toEqual([]);
    expect(signalOwners(map, 119, 2)).toEqual([last]);
    expect(map.bytes.size).toBe(2);
  });
  it("builds a sparse index for a large table without allocating a full 1MiB bit matrix", () => {
    const signals = Array.from({ length: 30000 }, (_, i) =>
      signal(String(i), "UNSIGNED8", i * 2),
    );
    const map = buildSignalByteMap(table(signals, 0, 1048576));
    expect(map.bytes.size).toBe(30000);
    expect(map.occupiedBits).toBe(240000);
    expect(map.conflicts).toEqual([]);
  });
});
