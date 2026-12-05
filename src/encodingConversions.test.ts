import { describe, it, expect } from "vitest";
import {
  encodeBase64,
  decodeBase64,
  convertRadix,
} from "./encodingConversions";
describe("Base64 tools", () => {
  it("round-trips UTF-8, emoji, line breaks, BOM and empty values", () => {
    for (const text of [
      "",
      "hello",
      "你好 🚆\nSendP",
      "\uFEFF原始内容",
      "\0\r\n",
    ])
      expect(decodeBase64(encodeBase64(text, "text"), "text")).toBe(text);
    expect(encodeBase64("hello", "text")).toBe("aGVsbG8=");
  });
  it("round-trips binary HEX and preserves zero and LF bytes", () => {
    expect(encodeBase64("AA AB AC 00 0A FF", "hex")).toBe("qqusAAr/");
    expect(decodeBase64("qqusAAr/", "hex")).toBe("AA AB AC 00 0A FF");
    expect(() => decodeBase64("/w==", "text")).toThrow("HEX");
    expect(() => encodeBase64("A FF", "hex")).toThrow("完整字节");
    expect(() => encodeBase64("GG", "hex")).toThrow("HEX");
  });
  it("accepts whitespace and omitted padding, rejects malformed and noncanonical encodings", () => {
    expect(decodeBase64(" Z g\n==\r", "text")).toBe("f");
    expect(decodeBase64("Zg", "text")).toBe("f");
    for (const value of [
      "a",
      "Zg=",
      "Zg===",
      "Zm9v$",
      "Zg==Zg==",
      "Zh==",
      "Zm9=",
      "__8=",
    ])
      expect(() => decodeBase64(value, "hex")).toThrow();
  });
  it("enforces UTF-8 byte rather than character bounds", () => {
    expect(() => encodeBase64("中".repeat(400000), "text")).toThrow("1 MiB");
    expect(() => encodeBase64("FF".repeat(1048577), "hex")).toThrow("1 MiB");
    expect(() => decodeBase64("A".repeat(2097153), "hex")).toThrow("过长");
  });
});
describe("base 2 through 16 integer conversion", () => {
  it("converts all 225 pairs exactly for positive and negative huge integers", () => {
    const n = 1234567890123456789012345678901234567890n;
    for (let from = 2; from <= 16; from++)
      for (let to = 2; to <= 16; to++)
        for (const value of [n, -n, 0n])
          expect(convertRadix(value.toString(from), from, to)).toBe(
            value.toString(to).toUpperCase(),
          );
  });
  it("accepts signs and matching prefixes, normalizes zeros and case", () => {
    expect(convertRadix(" -0x00ff ", 16, 2)).toBe("-11111111");
    expect(convertRadix("+0b1010", 2, 16)).toBe("A");
    expect(convertRadix("0o17", 8, 10)).toBe("15");
    expect(convertRadix("-000", 10, 16)).toBe("0");
  });
  it("rejects invalid digits, fractions, bad bases and overlong input", () => {
    for (const value of ["", "-", "0x", "1.5", "1e3", "1 0", "2"])
      expect(() => convertRadix(value, 2, 10)).toThrow();
    expect(() => convertRadix("G", 16, 10)).toThrow("有效数字");
    expect(() => convertRadix("1", 1, 10)).toThrow("进制");
    expect(() => convertRadix("1", 10, 17)).toThrow("进制");
    expect(() => convertRadix("1", 2.5, 16)).toThrow();
    expect(() => convertRadix("1".repeat(4097), 2, 10)).toThrow("4096");
  });
});
