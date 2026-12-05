import { describe, expect, it } from "vitest";
import signals from "./pma8t/signals.json";
import source from "./pma8t/template.json";
import { createPma8tTemplate, validateTemplate } from "./types";
import {
  defaultPayload,
  defaultSignalValue,
  payloadBytes,
  resetSignalValue,
  setSignalValue,
  signalValue,
} from "./pma8tSignals";

describe("PMA8T full-data preset", () => {
  it("contains the entire workbook signal list and validates as a portable template", () => {
    expect(signals).toHaveLength(24595);
    expect(() => validateTemplate(source)).not.toThrow();
    const preset = createPma8tTemplate();
    const payload = payloadBytes(
      preset.fields.find((field) => field.id === "payload")!.value,
    );
    expect(payload).toHaveLength(13904);
    expect(
      signals.every((signal) => Number.isFinite(signalValue(payload, signal))),
    ).toBe(true);
    const another = createPma8tTemplate();
    preset.variables.trainNumber = "9999";
    expect(another.variables.trainNumber).toBe("1106");
  });

  it("writes shared boolean bits without replacing neighboring bits", () => {
    const original = payloadBytes(
      source.fields.find((field) => field.id === "payload")!.value,
    );
    const bit0 = signals.find(
      (signal) => signal.offset === 37 && signal.bit === 0,
    )!;
    const bit1 = signals.find(
      (signal) => signal.offset === 37 && signal.bit === 1,
    )!;
    const changed = setSignalValue(
      setSignalValue(original, bit0, "1"),
      bit1,
      "1",
    );
    expect(signalValue(changed, bit0)).toBe(1);
    expect(signalValue(changed, bit1)).toBe(1);
    expect(changed[2]).toBe(3);
    expect(original[2]).toBe(0);
    expect(() => setSignalValue(original, bit0, "2")).toThrow();
  });

  it("writes big-endian values and rejects overflow and malformed integers", () => {
    const payload = payloadBytes(
      source.fields.find((field) => field.id === "payload")!.value,
    );
    const first = signals[0];
    const changed = setSignalValue(payload, first, "0x1234");
    expect(Array.from(changed.slice(0, 2))).toEqual([0x12, 0x34]);
    expect(signalValue(changed, first)).toBe(4660);
    for (const invalid of ["65536", "-1", "1.5", "1e2", ""]) {
      expect(() => setSignalValue(payload, first, invalid)).toThrow();
    }
  });
  it("restores one default without disturbing another bit in the same byte", () => {
    const defaults = payloadBytes(defaultPayload());
    const bit0 = signals.find(
      (signal) => signal.offset === 37 && signal.bit === 0,
    )!;
    const bit1 = signals.find(
      (signal) => signal.offset === 37 && signal.bit === 1,
    )!;
    const changed = setSignalValue(
      setSignalValue(defaults, bit0, "1"),
      bit1,
      "1",
    );
    const restored = resetSignalValue(changed, bit0);
    expect(signalValue(restored, bit0)).toBe(defaultSignalValue(bit0));
    expect(signalValue(restored, bit1)).toBe(1);
    expect(defaults[2]).toBe(0);
    expect(payloadBytes(defaultPayload())).toEqual(defaults);
  });
});
