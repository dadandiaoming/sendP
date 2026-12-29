import { decodeNifiInput, parseNifiFrames } from "./nifiDecoder";
import type { NifiFrame, NifiSource } from "./nifiDecoder";
export const CAPTURE_FILE_LIMIT = 64 * 1024 * 1024;
const MAX_RECORDS = 200000;
const MAX_NIFI_FRAMES = 200000;
const MAX_FLOWS = 4096;
export type CaptureRange = {
  wireOffset: number;
  length: number;
  fileOffset: number;
  packetNumber: number;
  capturedAt: string;
};
export type CaptureInfo = {
  transport: "TCP" | "UDP";
  endpoint: string;
  encoding: "binary" | "base64";
  decodedOffset: number;
  packetNumbers: number[];
  capturedAt: string;
  ranges: CaptureRange[];
};
type RecordPacket = {
  number: number;
  offset: number;
  bytes: Uint8Array;
  link: number;
  scope: string;
  time: string;
};
type Segment = {
  record: RecordPacket;
  data: Uint8Array;
  fileOffset: number;
  sequence: number;
  transport: "TCP" | "UDP";
  src: string;
  dst: string;
  flags: number;
};
class CaptureLimitError extends Error {}
class Issues {
  counts = new Map<string, number>();
  add(message: string) {
    if (this.counts.size < 100 || this.counts.has(message))
      this.counts.set(message, (this.counts.get(message) ?? 0) + 1);
  }
  list() {
    return [...this.counts].map(([text, count]) =>
      count > 1 ? `${text}（${count} 处）` : text,
    );
  }
}
const signature = (bytes: Uint8Array) =>
  Array.from(bytes.subarray(0, 4), (b) => b.toString(16).padStart(2, "0")).join(
    "",
  );
export const isCaptureFile = (bytes: Uint8Array) =>
  ["d4c3b2a1", "a1b2c3d4", "4d3cb2a1", "a1b23c4d", "0a0d0d0a"].includes(
    signature(bytes),
  );
const view = (bytes: Uint8Array) =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
function captureTime(
  seconds: bigint,
  fraction: bigint,
  resolution: bigint,
): string {
  const millis = Number(seconds * 1000n + (fraction * 1000n) / resolution);
  if (!Number.isFinite(millis) || Math.abs(millis) > 8.64e15) return "—";
  return new Date(millis).toISOString();
}
function readClassic(
  bytes: Uint8Array,
  records: RecordPacket[],
  issues: Issues,
) {
  check(bytes.length >= 24, "PCAP 全局头不完整");
  const magic = signature(bytes),
    le = magic === "d4c3b2a1" || magic === "4d3cb2a1";
  const resolution =
    magic === "4d3cb2a1" || magic === "a1b23c4d" ? 1000000000n : 1000000n;
  const data = view(bytes);
  check(
    data.getUint16(4, le) === 2 && data.getUint16(6, le) === 4,
    "不支持的 PCAP 版本（需要 2.4）",
  );
  const snap = data.getUint32(16, le),
    link = data.getUint32(20, le) & 0xffff;
  check(snap > 0, "PCAP snaplen 无效");
  let offset = 24,
    number = 0;
  while (offset < bytes.length) {
    check(++number <= MAX_RECORDS, "抓包记录超过 200000 条，请拆分文件");
    check(offset + 16 <= bytes.length, "PCAP 记录头截断，已保留前面的完整记录");
    const seconds = data.getUint32(offset, le),
      fraction = data.getUint32(offset + 4, le);
    const size = data.getUint32(offset + 8, le),
      original = data.getUint32(offset + 12, le);
    check(
      size <= snap && size <= original && offset + 16 + size <= bytes.length,
      "PCAP 记录长度无效或文件截断",
    );
    if (size < original)
      issues.add("部分抓包记录被 snaplen 截断，可能无法恢复完整报文");
    const time =
      BigInt(fraction) < resolution
        ? captureTime(BigInt(seconds), BigInt(fraction), resolution)
        : "—";
    if (time === "—") issues.add("部分抓包时间字段无效");
    records.push({
      number,
      offset: offset + 16,
      bytes: bytes.subarray(offset + 16, offset + 16 + size),
      link,
      scope: "pcap",
      time,
    });
    offset += 16 + size;
  }
}
type CaptureInterface = {
  link: number;
  snap: number;
  resolution: bigint;
  timeOffset: bigint;
};
function readNextGeneration(
  bytes: Uint8Array,
  records: RecordPacket[],
  issues: Issues,
) {
  const data = view(bytes);
  let offset = 0,
    le = true,
    section = -1,
    interfaces: CaptureInterface[] = [],
    number = 0,
    blocks = 0;
  while (offset < bytes.length) {
    check(++blocks <= MAX_RECORDS * 2, "PCAPNG 块数量过多，请拆分文件");
    check(offset + 12 <= bytes.length, "PCAPNG 块头截断");
    const sectionHeader = data.getUint32(offset) === 0x0a0d0d0a;
    if (sectionHeader) {
      const order = data.getUint32(offset + 8);
      check(
        order === 0x1a2b3c4d || order === 0x4d3c2b1a,
        "PCAPNG 字节序标志无效",
      );
      le = order === 0x4d3c2b1a;
      interfaces = [];
      section++;
    }
    check(section >= 0, "PCAPNG 缺少 Section Header");
    const type = data.getUint32(offset, le),
      size = data.getUint32(offset + 4, le),
      end = offset + size;
    check(
      size >= 12 &&
        size % 4 === 0 &&
        end <= bytes.length &&
        data.getUint32(end - 4, le) === size,
      "PCAPNG 块长度无效或文件截断",
    );
    if (sectionHeader) {
      check(
        size >= 28 && data.getUint16(offset + 12, le) === 1,
        "PCAPNG Section Header 版本或长度无效",
      );
    } else if (type === 1) {
      check(
        size >= 20 && interfaces.length < 1024,
        "PCAPNG 接口描述无效或接口过多",
      );
      const iface: CaptureInterface = {
        link: data.getUint16(offset + 8, le),
        snap: data.getUint32(offset + 12, le),
        resolution: 1000000n,
        timeOffset: 0n,
      };
      for (let p = offset + 16; p + 4 <= end - 4;) {
        const code = data.getUint16(p, le),
          length = data.getUint16(p + 2, le);
        p += 4;
        if (code === 0) break;
        check(p + Math.ceil(length / 4) * 4 <= end - 4, "PCAPNG 接口选项截断");
        if (code === 9) {
          check(length === 1, "PCAPNG 时间精度选项无效");
          const exponent = bytes[p] & 127;
          iface.resolution = (bytes[p] & 128 ? 2n : 10n) ** BigInt(exponent);
        }
        if (code === 14) {
          check(length === 8, "PCAPNG 时间偏移选项无效");
          iface.timeOffset = data.getBigInt64(p, le);
        }
        p += Math.ceil(length / 4) * 4;
      }
      interfaces.push(iface);
    } else if (type === 6 || type === 2 || type === 3) {
      check(++number <= MAX_RECORDS, "抓包记录超过 200000 条，请拆分文件");
      check(size >= (type === 3 ? 16 : 32), "PCAPNG 数据包块过短");
      const ifaceId =
        type === 3
          ? 0
          : type === 2
            ? data.getUint16(offset + 8, le)
            : data.getUint32(offset + 8, le);
      const iface = interfaces[ifaceId];
      check(iface, "PCAPNG 引用了不存在的接口");
      let count: number,
        original: number,
        packetOffset: number,
        time = "—";
      if (type === 3) {
        original = data.getUint32(offset + 8, le);
        count = Math.min(original, iface.snap || original);
        packetOffset = offset + 12;
        issues.add(
          "Simple Packet Block 没有抓包时间，报文时间仍从 NiFi 包头读取",
        );
      } else {
        const ticks =
          BigInt(data.getUint32(offset + 12, le)) * 0x100000000n +
          BigInt(data.getUint32(offset + 16, le));
        time = captureTime(
          ticks / iface.resolution + iface.timeOffset,
          ticks % iface.resolution,
          iface.resolution,
        );
        count = data.getUint32(offset + 20, le);
        original = data.getUint32(offset + 24, le);
        packetOffset = offset + 28;
      }
      check(
        count <= original &&
          (!iface.snap || count <= iface.snap) &&
          packetOffset + Math.ceil(count / 4) * 4 <= end - 4,
        "PCAPNG 数据包长度无效",
      );
      if (count < original)
        issues.add("部分抓包记录被 snaplen 截断，可能无法恢复完整报文");
      records.push({
        number,
        offset: packetOffset,
        bytes: bytes.subarray(packetOffset, packetOffset + count),
        link: iface.link,
        scope: `${section}/${ifaceId}`,
        time,
      });
    }
    offset = end;
  }
}
function networkSegment(
  record: RecordPacket,
  issues: Issues,
): Segment | undefined {
  const b = record.bytes,
    d = view(b);
  let start: number, ether: number;
  if (record.link === 1) {
    check(b.length >= 14, "以太网头截断");
    start = 14;
    ether = d.getUint16(12);
    for (let tags = 0; [0x8100, 0x88a8, 0x9100].includes(ether); tags++) {
      check(tags < 8 && start + 4 <= b.length, "VLAN 头无效或截断");
      ether = d.getUint16(start + 2);
      start += 4;
    }
  } else if (record.link === 113) {
    check(b.length >= 16, "Linux SLL 头截断");
    start = 16;
    ether = d.getUint16(14);
  } else if (record.link === 276) {
    check(b.length >= 20, "Linux SLL2 头截断");
    start = 20;
    ether = d.getUint16(0);
  } else if ([101, 12, 228, 229].includes(record.link)) {
    check(b.length > 0, "RAW IP 包为空");
    start = 0;
    ether = b[0] >> 4 === 6 ? 0x86dd : 0x800;
  } else if ([0, 108].includes(record.link)) {
    check(b.length >= 5, "Loopback 头截断");
    start = 4;
    ether = b[4] >> 4 === 6 ? 0x86dd : 0x800;
  } else {
    issues.add(`跳过不支持的链路类型 ${record.link}`);
    return;
  }
  let protocol: number, end: number, src: string, dst: string;
  if (ether === 0x800) {
    check(
      start + 20 <= b.length && b[start] >> 4 === 4,
      "IPv4 头截断或版本无效",
    );
    const header = (b[start] & 15) * 4,
      length = d.getUint16(start + 2);
    check(
      header >= 20 && length >= header && start + length <= b.length,
      "IPv4 包长度无效或抓包截断",
    );
    if (d.getUint16(start + 6) & 0x3fff) {
      issues.add("跳过 IPv4 分片；需完整 IP 数据报才能解析");
      return;
    }
    protocol = b[start + 9];
    end = start + length;
    src = Array.from(b.subarray(start + 12, start + 16)).join(".");
    dst = Array.from(b.subarray(start + 16, start + 20)).join(".");
    start += header;
  } else if (ether === 0x86dd) {
    check(
      start + 40 <= b.length && b[start] >> 4 === 6,
      "IPv6 头截断或版本无效",
    );
    const length = d.getUint16(start + 4);
    check(
      length > 0 && start + 40 + length <= b.length,
      "IPv6 包长度无效或抓包截断",
    );
    const address = (p: number) =>
      `[${Array.from({ length: 8 }, (_, i) => d.getUint16(p + i * 2).toString(16)).join(":")}]`;
    src = address(start + 8);
    dst = address(start + 24);
    protocol = b[start + 6];
    end = start + 40 + length;
    start += 40;
    for (
      let extensions = 0;
      [0, 43, 60, 51, 44].includes(protocol);
      extensions++
    ) {
      check(extensions < 16 && start + 2 <= end, "IPv6 扩展头无效");
      if (protocol === 44) {
        issues.add("跳过 IPv6 分片；需完整 IP 数据报才能解析");
        return;
      }
      const size =
        protocol === 51 ? (b[start + 1] + 2) * 4 : (b[start + 1] + 1) * 8;
      check(start + size <= end, "IPv6 扩展头截断");
      protocol = b[start];
      start += size;
    }
  } else return;
  if (protocol !== 6 && protocol !== 17) return;
  check(start + (protocol === 6 ? 20 : 8) <= end, "TCP/UDP 头截断");
  src += `:${d.getUint16(start)}`;
  dst += `:${d.getUint16(start + 2)}`;
  if (protocol === 17) {
    const size = d.getUint16(start + 4);
    check(size >= 8 && start + size <= end, "UDP 长度无效或截断");
    return {
      record,
      src,
      dst,
      transport: "UDP",
      flags: 0,
      sequence: 0,
      fileOffset: record.offset + start + 8,
      data: b.subarray(start + 8, start + size),
    };
  }
  const size = (b[start + 12] >> 4) * 4;
  check(size >= 20 && start + size <= end, "TCP 头长度无效");
  const flags = b[start + 13],
    sequence = (d.getUint32(start + 4) + (flags & 2 ? 1 : 0)) >>> 0;
  return {
    record,
    src,
    dst,
    transport: "TCP",
    flags,
    sequence,
    fileOffset: record.offset + start + size,
    data: b.subarray(start + size, end),
  };
}
function originRanges(
  chunks: CaptureRange[],
  start: number,
  end: number,
  base: number,
): CaptureRange[] {
  const output: CaptureRange[] = [];
  let lo = 0,
    hi = chunks.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2),
      chunk = chunks[mid];
    if (chunk.wireOffset + chunk.length <= start) lo = mid + 1;
    else hi = mid;
  }
  for (let i = lo; i < chunks.length && chunks[i].wireOffset < end; i++) {
    const chunk = chunks[i];
    const a = Math.max(chunk.wireOffset, start),
      z = Math.min(chunk.wireOffset + chunk.length, end);
    if (z > a)
      output.push({
        ...chunk,
        wireOffset: a - base,
        length: z - a,
        fileOffset: chunk.fileOffset + a - chunk.wireOffset,
      });
  }
  return output;
}
export function captureLocations(
  frame: NifiFrame,
  offset: number,
  width: number,
): CaptureRange[] {
  const capture = frame.capture;
  if (!capture) return [];
  const logical = offset + capture.decodedOffset;
  const start =
    capture.encoding === "base64" ? Math.floor(logical / 3) * 4 : offset;
  const end =
    capture.encoding === "base64"
      ? Math.ceil((logical + width) / 3) * 4
      : offset + width;
  return originRanges(capture.ranges, start, end, 0);
}
function scanStream(
  data: Uint8Array,
  chunks: CaptureRange[],
  transport: "TCP" | "UDP",
  endpoint: string,
  frames: NifiFrame[],
  issues: Issues,
) {
  const append = (
    frame: NifiFrame,
    start: number,
    length: number,
    encoding: "binary" | "base64",
    decodedOffset = 0,
  ) => {
    if (frames.length >= MAX_NIFI_FRAMES)
      throw new CaptureLimitError(
        "单个抓包最多解析 200000 个 NiFi 报文，请拆分文件",
      );
    const a =
      encoding === "base64" ? start + Math.floor(decodedOffset / 3) * 4 : start;
    const end =
      encoding === "base64"
        ? start + Math.ceil((decodedOffset + frame.bytes.length) / 3) * 4
        : start + length;
    const ranges = originRanges(chunks, a, end, start);
    const packets = [...new Set(ranges.map((r) => r.packetNumber))].sort(
      (x, y) => x - y,
    );
    frame.capture = {
      transport,
      endpoint,
      encoding,
      decodedOffset,
      ranges,
      packetNumbers: packets,
      capturedAt:
        ranges.find((r) => r.packetNumber === packets[0])?.capturedAt ?? "—",
    };
    frames.push(frame);
  };
  for (let offset = 0; offset + 3 <= data.length;) {
    if (
      data[offset] !== 0xaa ||
      data[offset + 1] !== 0xab ||
      data[offset + 2] !== 0xac
    ) {
      offset++;
      continue;
    }
    if (offset + 35 > data.length) {
      issues.add("部分 NiFi 报文头不完整，已跳过");
      break;
    }
    const length = data[offset + 33] * 256 + data[offset + 34] + 40;
    if (offset + length > data.length) {
      issues.add("部分 NiFi 报文不完整（抓包开始/结束、缺段或截断），已跳过");
      offset++;
      continue;
    }
    try {
      const [frame] = parseNifiFrames(data.subarray(offset, offset + length));
      frame.fileOffset = offset;
      append(frame, offset, length, "binary");
      offset += length;
    } catch (error) {
      if (error instanceof CaptureLimitError) throw error;
      issues.add("部分候选 NiFi 报文头、长度、分包号或包尾无效，已跳过");
      offset++;
    }
  }
  // Base64 records are independently delimited lines; incomplete lines never join across gaps.
  if (
    !data.every((b) => b === 9 || b === 10 || b === 13 || (b >= 32 && b <= 126))
  )
    return;
  let lineStart = 0;
  for (let end = 0; end <= data.length; end++)
    if (end === data.length || data[end] === 10) {
      let start = lineStart,
        stop = end;
      lineStart = end + 1;
      while (start < stop && [9, 13, 32].includes(data[start])) start++;
      while (stop > start && [9, 13, 32].includes(data[stop - 1])) stop--;
      if (stop - start < 52) continue;
      try {
        const decoded = decodeNifiInput(data.subarray(start, stop), "base64");
        if (decoded[0] !== 0xaa || decoded[1] !== 0xab || decoded[2] !== 0xac)
          continue;
        for (const frame of parseNifiFrames(decoded))
          append(frame, start, stop - start, "base64", frame.fileOffset);
      } catch (error) {
        if (error instanceof CaptureLimitError) throw error;
        if (String.fromCharCode(...data.subarray(start, start + 4)) === "qqus")
          issues.add("部分 Base64 NiFi 行不完整或格式无效，已跳过");
      }
    }
}
function reassemble(segments: Segment[], frames: NifiFrame[], issues: Issues) {
  const reference = segments[0].sequence;
  const sorted = segments
    .map((segment) => ({
      segment,
      start: ((segment.sequence - reference + 0x80000000) >>> 0) - 0x80000000,
    }))
    .sort(
      (a, b) =>
        a.start - b.start || a.segment.record.number - b.segment.record.number,
    );
  const capacity = segments.reduce((n, s) => n + s.data.length, 0);
  const buffer = new Uint8Array(capacity);
  let start = sorted[0].start,
    length = 0,
    chunks: CaptureRange[] = [],
    conflict = false;
  const first = segments[0],
    endpoint = `${first.src} → ${first.dst}`;
  const finish = () => {
    if (length && !conflict)
      scanStream(
        buffer.subarray(0, length),
        chunks,
        "TCP",
        endpoint,
        frames,
        issues,
      );
  };
  for (const { segment, start: position } of sorted) {
    if (position > start + length) {
      finish();
      issues.add("TCP 流存在缺段，缺口两侧独立解析，未拼接缺失字节");
      start = position;
      length = 0;
      chunks = [];
      conflict = false;
    }
    const offset = position - start,
      overlap = Math.min(segment.data.length, length - offset);
    for (let i = 0; i < overlap; i++)
      if (buffer[offset + i] !== segment.data[i]) {
        conflict = true;
        issues.add("TCP 重传重叠字节冲突，该连续数据段未解析");
        break;
      }
    const extra = segment.data.length - Math.max(0, overlap);
    if (extra > 0) {
      buffer.set(segment.data.subarray(overlap), length);
      chunks.push({
        wireOffset: length,
        length: extra,
        fileOffset: segment.fileOffset + overlap,
        packetNumber: segment.record.number,
        capturedAt: segment.record.time,
      });
      length += extra;
    }
  }
  finish();
}
export function parseCapture(name: string, bytes: Uint8Array): NifiSource {
  check(
    bytes.length > 0 && bytes.length <= CAPTURE_FILE_LIMIT,
    "PCAP/PCAPNG 文件须为 1 字节至 64 MiB",
  );
  check(isCaptureFile(bytes), "无法识别 PCAP/PCAPNG 文件头");
  const issues = new Issues(),
    records: RecordPacket[] = [],
    frames: NifiFrame[] = [];
  try {
    if (signature(bytes) === "0a0d0d0a")
      readNextGeneration(bytes, records, issues);
    else readClassic(bytes, records, issues);
  } catch (error) {
    issues.add((error as Error).message);
  }
  const flows = new Map<string, Segment[]>();
  const connections = new Map<
    string,
    { generation: number; syn: string; closed: boolean }
  >();
  for (const record of records) {
    let segment: Segment | undefined;
    try {
      segment = networkSegment(record, issues);
    } catch (error) {
      issues.add((error as Error).message);
      continue;
    }
    if (!segment) continue;
    if (segment.transport === "UDP") {
      if (segment.data.length)
        scanStream(
          segment.data,
          [
            {
              wireOffset: 0,
              length: segment.data.length,
              fileOffset: segment.fileOffset,
              packetNumber: record.number,
              capturedAt: record.time,
            },
          ],
          "UDP",
          `${segment.src} → ${segment.dst}`,
          frames,
          issues,
        );
      continue;
    }
    const endpoints = [segment.src, segment.dst].sort().join("|");
    const key = `${record.scope}/${endpoints}`;
    let connection = connections.get(key);
    const syn =
      segment.flags & 2 && !(segment.flags & 16)
        ? `${segment.src}/${segment.sequence}`
        : "";
    if (!connection || (syn && (syn !== connection.syn || connection.closed))) {
      check(
        connections.size < MAX_FLOWS || connections.has(key),
        "TCP 连接超过 4096 个，请按端口筛选后导出抓包",
      );
      connection = {
        generation: (connection?.generation ?? -1) + 1,
        syn,
        closed: false,
      };
      connections.set(key, connection);
    }
    if (segment.data.length) {
      const flowKey = `${key}/${connection.generation}/${segment.src}`;
      check(
        flows.size < MAX_FLOWS || flows.has(flowKey),
        "TCP 数据流超过 4096 条，请拆分抓包",
      );
      const flow = flows.get(flowKey);
      if (flow) flow.push(segment);
      else flows.set(flowKey, [segment]);
    }
    if (segment.flags & 5) connection.closed = true;
  }
  for (const flow of flows.values()) reassemble(flow, frames, issues);
  frames.sort(
    (a, b) =>
      a.capture!.packetNumbers[0] - b.capture!.packetNumbers[0] ||
      a.fileOffset - b.fileOffset,
  );
  const warnings = issues.list();
  return frames.length
    ? { name, frames, warnings }
    : {
        name,
        frames: [],
        warnings,
        error: `抓包中未找到完整的 NiFi 明文报文（支持 TCP/UDP）。${warnings.slice(0, 3).join("；")}`,
      };
}
