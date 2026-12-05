const LIMIT = 1024 * 1024;
export type ByteFormat = "text" | "hex";
export function encodeBase64(input: string, format: ByteFormat): string {
  let bytes: Uint8Array;
  if (format === "hex") {
    const hex = input.replace(/\s/g, "");
    if (hex.length > LIMIT * 2) throw new Error("最多处理 1 MiB 数据。");
    if (hex.length % 2 || !/^[\da-f]*$/i.test(hex))
      throw new Error("HEX 需要完整字节，例如 AA 0A FF。");
    bytes = Uint8Array.from({ length: hex.length / 2 }, (_, i) =>
      parseInt(hex.slice(i * 2, i * 2 + 2), 16),
    );
  } else {
    if (input.length > LIMIT) throw new Error("最多处理 1 MiB UTF-8 数据。");
    bytes = new TextEncoder().encode(input);
  }
  if (bytes.length > LIMIT) throw new Error("最多处理 1 MiB 数据。");
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192)
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}
export function decodeBase64(input: string, format: ByteFormat): string {
  if (input.length > LIMIT * 2)
    throw new Error("Base64 输入过长，最多处理 1 MiB 原始数据。");
  const clean = input.replace(/[\t\n\r ]/g, "");
  let padded = clean;
  if (!clean.includes("=")) padded += "=".repeat((4 - (clean.length % 4)) % 4);
  if (
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(
      padded,
    )
  )
    throw new Error("Base64 格式无效，请检查字符和末尾补位。");
  const binary = atob(padded);
  if (btoa(binary) !== padded)
    throw new Error("Base64 尾部编码无效，请检查最后几个字符。");
  if (binary.length > LIMIT) throw new Error("最多处理 1 MiB 原始数据。");
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  if (format === "hex")
    return Array.from(bytes, (b) =>
      b.toString(16).padStart(2, "0").toUpperCase(),
    ).join(" ");
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      bytes,
    );
  } catch {
    throw new Error("解码结果不是有效 UTF-8 文本，请改用 HEX 查看二进制内容。");
  }
}
export function convertRadix(input: string, from: number, to: number): string {
  if (![from, to].every((n) => Number.isInteger(n) && n >= 2 && n <= 16))
    throw new Error("进制须为 2～16 的整数。");
  let digits = input.trim().toLowerCase();
  const negative = digits.startsWith("-");
  if (/^[+-]/.test(digits)) digits = digits.slice(1);
  const prefix =
    from === 16 ? "0x" : from === 8 ? "0o" : from === 2 ? "0b" : "";
  if (prefix && digits.startsWith(prefix)) digits = digits.slice(2);
  if (!digits) throw new Error("请输入需要转换的整数。");
  if (digits.length > 4096) throw new Error("最多输入 4096 位数字。");
  let value = 0n;
  for (const char of digits) {
    const digit = "0123456789abcdef".indexOf(char);
    if (digit < 0 || digit >= from)
      throw new Error(`「${char}」不是 ${from} 进制的有效数字。`);
    value = value * BigInt(from) + BigInt(digit);
  }
  return (negative ? -value : value).toString(to).toUpperCase();
}
