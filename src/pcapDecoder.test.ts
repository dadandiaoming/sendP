import { beforeAll, describe, expect, it } from "vitest";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { captureLocations, isCaptureFile, parseCapture } from "./pcapDecoder";
import { parsePacketSource } from "./packetImport";
import { queryNifiBatch } from "./nifiDecoder";
import type { Pma8tSignal } from "./pma8tSignals";
const concat = (...arrays: Uint8Array[]) => {
  const output = new Uint8Array(arrays.reduce((n, b) => n + b.length, 0));
  let offset = 0;
  for (const bytes of arrays) {
    output.set(bytes, offset);
    offset += bytes.length;
  }
  return output;
};
function nifi(train = "0015", value = 41048, frameSerialId = 0) {
  const bytes = new Uint8Array(1192),
    d = new DataView(bytes.buffer);
  bytes.set([0xaa, 0xab, 0xac, 0, 0, 50]);
  bytes.set(new TextEncoder().encode("000A8S"), 6);
  bytes.set(new TextEncoder().encode(train), 14);
  bytes[23] = frameSerialId;
  bytes[24] = 12;
  bytes.set([26, 12, 28, 13, 58, 55, 7, 38], 25);
  d.setUint16(33, 1152);
  d.setUint16(635, value);
  d.setUint16(821, 11);
  bytes.set([0xba, 0xbb, 0xbc], 1189);
  return bytes;
}
function network(
  payload: Uint8Array,
  options: {
    udp?: boolean;
    seq?: number;
    flags?: number;
    port?: number;
    reverse?: boolean;
    vlan?: boolean;
    ipv6?: boolean;
  } = {},
) {
  const ethernet = options.vlan ? 18 : 14,
    ip = options.ipv6 ? 40 : 20,
    transport = options.udp ? 8 : 20;
  const bytes = new Uint8Array(ethernet + ip + transport + payload.length),
    d = new DataView(bytes.buffer);
  d.setUint16(12, options.vlan ? 0x8100 : options.ipv6 ? 0x86dd : 0x800);
  if (options.vlan) d.setUint16(16, options.ipv6 ? 0x86dd : 0x800);
  const start = ethernet,
    tcp = start + ip;
  if (options.ipv6) {
    bytes[start] = 0x60;
    d.setUint16(start + 4, transport + payload.length);
    bytes[start + 6] = options.udp ? 17 : 6;
    bytes[start + 23] = 1;
    bytes[start + 39] = 2;
  } else {
    bytes[start] = 0x45;
    d.setUint16(start + 2, ip + transport + payload.length);
    bytes[start + 8] = 64;
    bytes[start + 9] = options.udp ? 17 : 6;
    bytes.set([10, 0, 0, options.reverse ? 2 : 1], start + 12);
    bytes.set([10, 0, 0, options.reverse ? 1 : 2], start + 16);
  }
  d.setUint16(tcp, options.reverse ? 9980 : (options.port ?? 50000));
  d.setUint16(tcp + 2, options.reverse ? (options.port ?? 50000) : 9980);
  if (options.udp) d.setUint16(tcp + 4, transport + payload.length);
  else {
    d.setUint32(tcp + 4, options.seq ?? 1000);
    bytes[tcp + 12] = 0x50;
    bytes[tcp + 13] = options.flags ?? 0x18;
  }
  bytes.set(payload, tcp + transport);
  return bytes;
}
function pcap(packets: Uint8Array[], le = true, nano = false, link = 1) {
  const header = new Uint8Array(24),
    d = new DataView(header.buffer);
  d.setUint32(0, nano ? 0xa1b23c4d : 0xa1b2c3d4, le);
  d.setUint16(4, 2, le);
  d.setUint16(6, 4, le);
  d.setUint32(16, 65535, le);
  d.setUint32(20, link, le);
  return concat(
    header,
    ...packets.map((packet, i) => {
      const h = new Uint8Array(16),
        v = new DataView(h.buffer);
      v.setUint32(0, 1700000000 + i, le);
      v.setUint32(4, nano ? 123000000 : 123000, le);
      v.setUint32(8, packet.length, le);
      v.setUint32(12, packet.length, le);
      return concat(h, packet);
    }),
  );
}
function block(type: number, body: Uint8Array, le: boolean) {
  const bytes = new Uint8Array(12 + Math.ceil(body.length / 4) * 4),
    d = new DataView(bytes.buffer);
  d.setUint32(0, type, le);
  d.setUint32(4, bytes.length, le);
  bytes.set(body, 8);
  d.setUint32(bytes.length - 4, bytes.length, le);
  return bytes;
}
function pcapng(
  packets: Uint8Array[],
  le = true,
  options: {
    simple?: boolean;
    resolution?: number;
    timeOffset?: bigint;
    ticks?: bigint;
  } = {},
) {
  const section = new Uint8Array(16),
    sd = new DataView(section.buffer);
  sd.setUint32(0, 0x1a2b3c4d, le);
  sd.setUint16(4, 1, le);
  sd.setBigInt64(8, -1n, le);
  const iface = new Uint8Array(8),
    id = new DataView(iface.buffer);
  id.setUint16(0, 1, le);
  id.setUint32(4, 65535, le);
  const opts: Uint8Array[] = [];
  if (options.resolution !== undefined) {
    const option = new Uint8Array(8),
      d = new DataView(option.buffer);
    d.setUint16(0, 9, le);
    d.setUint16(2, 1, le);
    option[4] = options.resolution;
    opts.push(option);
  }
  if (options.timeOffset !== undefined) {
    const option = new Uint8Array(12),
      d = new DataView(option.buffer);
    d.setUint16(0, 14, le);
    d.setUint16(2, 8, le);
    d.setBigInt64(4, options.timeOffset, le);
    opts.push(option);
  }
  return concat(
    block(0x0a0d0d0a, section, le),
    block(1, concat(iface, ...opts), le),
    ...packets.map((packet, i) => {
      const head = new Uint8Array(options.simple ? 4 : 20),
        d = new DataView(head.buffer);
      if (options.simple) d.setUint32(0, packet.length, le);
      else {
        const ticks = options.ticks ?? 1700000000123000n + BigInt(i) * 1000000n;
        d.setUint32(4, Number(ticks >> 32n), le);
        d.setUint32(8, Number(ticks & 0xffffffffn), le);
        d.setUint32(12, packet.length, le);
        d.setUint32(16, packet.length, le);
      }
      return block(options.simple ? 3 : 6, concat(head, packet), le);
    }),
  );
}
const signal: Pma8tSignal = {
  id: "30000106350",
  row: 2,
  system: "",
  car: "1",
  port: "",
  name: "生命信号",
  description: "",
  note: "",
  kind: "UNSIGNED16",
  offset: 635,
  bit: 0,
  packageId: "1",
  projectCode: "A8S",
};
const b64 = (bytes: Uint8Array) =>
  new TextEncoder().encode(btoa(String.fromCharCode(...bytes)) + "\n");

beforeAll(() => {
  if (!process.env.SENDP_PCAP_FIXTURE_DIR) return;
  const output = process.env.SENDP_PCAP_FIXTURE_DIR;
  mkdirSync(output, { recursive: true });
  const bytes = nifi(),
    second = nifi("0016", 42);
  writeFileSync(
    `${output}/split.pcap`,
    pcap([
      network(bytes.subarray(636), { seq: 1636 }),
      network(bytes.subarray(0, 636)),
      network(second, { port: 50001 }),
    ]),
  );
  writeFileSync(
    `${output}/udp.pcapng`,
    pcapng([network(bytes, { udp: true })]),
  );
  writeFileSync(`${output}/base64.pcap`, pcap([network(b64(bytes))]));
});
describe("PCAP/PCAPNG extraction, reassembly and source byte locations", () => {
  it.each([
    [true, false],
    [false, false],
    [true, true],
    [false, true],
  ])("reads classic PCAP byte order %s / nanoseconds %s", (le, nano) => {
    const input = pcap([network(nifi(), { udp: true })], le, nano);
    expect(isCaptureFile(input)).toBe(true);
    const source = parseCapture("capture.pcap", input),
      frame = source.frames[0];
    expect(source.error).toBeUndefined();
    expect(frame).toMatchObject({
      train: "0015",
      frameSerialId: 0,
      packageId: 1,
      totalPackages: 12,
      timestamp: "2026-12-28 13:58:55.738",
      capture: {
        transport: "UDP",
        capturedAt: "2023-11-14T22:13:20.123Z",
        packetNumbers: [1],
      },
    });
    const [result] = queryNifiBatch([source], [signal], [signal.id]);
    expect(result.value).toBe("41048");
    const [range] = captureLocations(frame, result.offset!, result.width!);
    expect(range).toMatchObject({
      fileOffset: 82 + 635,
      length: 2,
      packetNumber: 1,
    });
    expect(
      Array.from(input.subarray(range.fileOffset, range.fileOffset + 2)),
    ).toEqual([0xa0, 0x58]);
  });
  it("reassembles out-of-order TCP segments and maps a signal split across two capture records", () => {
    const bytes = nifi(),
      input = pcap([
        network(bytes.subarray(636), { seq: 1636 }),
        network(bytes.subarray(0, 636)),
      ]);
    const source = parseCapture("split.pcap", input);
    expect(source.frames).toHaveLength(1);
    expect(source.frames[0].bytes).toEqual(bytes);
    const ranges = captureLocations(source.frames[0], 635, 2);
    expect(ranges.map((r) => [r.packetNumber, r.length])).toEqual([
      [2, 1],
      [1, 1],
    ]);
    expect(ranges.map((r) => input[r.fileOffset])).toEqual([0xa0, 0x58]);
  });
  it("deduplicates retransmissions and handles coalesced NiFi frames", () => {
    const bytes = concat(nifi(), nifi("0015", 42));
    const source = parseCapture(
      "retrans.pcap",
      pcap([
        network(bytes.subarray(0, 700)),
        network(bytes.subarray(500), { seq: 1500 }),
        network(bytes.subarray(0, 700)),
      ]),
    );
    expect(source.frames).toHaveLength(2);
    expect(
      queryNifiBatch([source], [signal], [signal.id]).map((r) => r.value),
    ).toEqual(["41048", "42"]);
  });
  it("does not blend different TCP connections, directions or reused connection sessions", () => {
    const first = nifi(),
      second = nifi("0016", 42),
      empty = new Uint8Array();
    const source = parseCapture(
      "flows.pcap",
      pcap([
        network(first.subarray(0, 636)),
        network(second, { port: 50001 }),
        network(first.subarray(636), { seq: 1636 }),
        network(second, { reverse: true }),
        network(empty, { flags: 1, seq: 2192 }),
        network(empty, { flags: 2, seq: 999 }),
        network(second),
      ]),
    );
    expect(source.frames).toHaveLength(4);
    expect(source.frames.map((f) => f.train)).toEqual([
      "0015",
      "0016",
      "0016",
      "0016",
    ]);
    const unrelated = parseCapture(
      "unrelated.pcap",
      pcap([
        network(first.subarray(0, 636)),
        network(first.subarray(636), { seq: 1636, port: 50001 }),
      ]),
    );
    expect(unrelated.frames).toHaveLength(0);
  });
  it("handles sequence-number wrap and SYN carrying data", () => {
    const bytes = nifi();
    const source = parseCapture(
      "wrap.pcap",
      pcap([
        network(bytes.subarray(0, 20), { seq: 0xfffffff0 }),
        network(bytes.subarray(20), { seq: 4 }),
      ]),
    );
    expect(source.frames[0].bytes).toEqual(bytes);
    const syn = parseCapture(
      "syn.pcap",
      pcap([
        network(bytes.subarray(0, 100), { seq: 1000, flags: 2 }),
        network(bytes.subarray(100), { seq: 1101 }),
      ]),
    );
    expect(syn.frames[0].bytes).toEqual(bytes);
  });
  it("isolates conflicting TCP retransmissions and keeps another valid flow", () => {
    const bytes = nifi(),
      conflict = bytes.slice();
    conflict[635] = 0;
    const source = parseCapture(
      "conflict.pcap",
      pcap([
        network(bytes),
        network(conflict),
        network(nifi("0016", 42), { port: 50001 }),
      ]),
    );
    expect(source.frames).toHaveLength(1);
    expect(source.frames[0].train).toBe("0016");
    expect(source.warnings?.join()).toContain("重叠字节冲突");
  });
  it("never joins across TCP gaps or UDP datagrams", () => {
    const bytes = nifi();
    const source = parseCapture(
      "gap.pcap",
      pcap([
        network(bytes.subarray(0, 100)),
        network(bytes.subarray(110), { seq: 1110 }),
        network(bytes, { seq: 5000 }),
      ]),
    );
    expect(source.frames).toHaveLength(1);
    expect(source.warnings?.join()).toContain("缺段");
    expect(
      parseCapture(
        "udp-split.pcap",
        pcap([
          network(bytes.subarray(0, 100), { udp: true }),
          network(bytes.subarray(100), { udp: true }),
        ]),
      ).frames,
    ).toHaveLength(0);
  });
  it("decodes Base64 NiFi lines across TCP segments and maps full Base64 groups to file offsets", () => {
    const text = b64(nifi()),
      split = 848;
    const input = pcap([
      network(text.subarray(0, split)),
      network(text.subarray(split), { seq: 1000 + split }),
    ]);
    const source = parseCapture("base64.pcap", input),
      frame = source.frames[0];
    expect(frame.capture?.encoding).toBe("base64");
    expect(frame.bytes).toEqual(nifi());
    const ranges = captureLocations(frame, 635, 2),
      characters = concat(
        ...ranges.map((r) =>
          input.subarray(r.fileOffset, r.fileOffset + r.length),
        ),
      );
    expect(new TextDecoder().decode(characters)).toBe(
      btoa(String.fromCharCode(...nifi())).slice(844, 852),
    );
    expect(ranges.map((r) => r.packetNumber)).toEqual([1, 2]);
  });
  it.each([true, false])(
    "reads PCAPNG enhanced blocks and separate sections (little endian %s)",
    (le) => {
      const input = concat(
        pcapng([network(nifi(), { udp: true })], le),
        pcapng([network(nifi("0016", 42))], !le),
      );
      const source = parseCapture("multiple.pcapng", input);
      expect(source.frames).toHaveLength(2);
      expect(source.frames.map((f) => f.train)).toEqual(["0015", "0016"]);
      expect(source.frames[0].capture?.capturedAt).toBe(
        "2023-11-14T22:13:20.123Z",
      );
    },
  );
  it("honors PCAPNG timestamp resolution and signed offset; simple blocks do not invent a capture time", () => {
    const source = parseCapture(
      "time.pcapng",
      pcapng([network(nifi())], true, {
        resolution: 0x8a,
        timeOffset: -1n,
        ticks: 12345n,
      }),
    );
    expect(source.frames[0].capture?.capturedAt).toBe(
      "1970-01-01T00:00:11.055Z",
    );
    const simple = parseCapture(
      "simple.pcapng",
      pcapng([network(nifi())], true, { simple: true }),
    );
    expect(simple.frames[0].capture?.capturedAt).toBe("—");
    expect(simple.frames[0].timestamp).toBe("2026-12-28 13:58:55.738");
  });
  it("supports VLAN, IPv6, RAW IP, Linux cooked and loopback link headers", () => {
    for (const options of [
      { vlan: true },
      { ipv6: true },
      { vlan: true, ipv6: true },
    ])
      expect(
        parseCapture("links.pcap", pcap([network(nifi(), options)])).frames,
      ).toHaveLength(1);
    const raw = network(nifi()).subarray(14);
    const sll = new Uint8Array(16);
    new DataView(sll.buffer).setUint16(14, 0x800);
    const sll2 = new Uint8Array(20);
    new DataView(sll2.buffer).setUint16(0, 0x800);
    for (const [link, bytes] of [
      [101, raw],
      [113, concat(sll, raw)],
      [276, concat(sll2, raw)],
      [0, concat(new Uint8Array([2, 0, 0, 0]), raw)],
    ] as const)
      expect(
        parseCapture("link.pcap", pcap([bytes], true, false, link)).frames,
      ).toHaveLength(1);
  });
  it("reports truncation and unsupported traffic without discarding valid records", () => {
    const good = network(nifi(), { udp: true }),
      bad = good.slice(0, -20);
    const source = parseCapture(
      "truncated.pcap",
      concat(pcap([bad, good]), new Uint8Array([1, 2, 3])),
    );
    expect(source.frames).toHaveLength(1);
    expect(source.warnings?.join()).toContain("截断");
    const fragment = good.slice();
    new DataView(fragment.buffer).setUint16(20, 0x2000);
    expect(
      parseCapture("fragment.pcap", pcap([fragment])).warnings?.join(),
    ).toContain("IPv4 分片");
    expect(
      parseCapture("link.pcap", pcap([good], true, false, 999)).error,
    ).toContain("链路类型 999");
  });
  it("maps frameSerialId 0 to packageId 1 and frameSerialId 1 to packageId 2", () => {
    const zero = nifi("0002", 41048, 0);
    const one = nifi("0002", 0, 1);
    const source = parseCapture(
      "zero-based.pcap",
      pcap([network(zero, { udp: true }), network(one, { udp: true })]),
    );
    expect(
      source.frames.map((frame) => [frame.frameSerialId, frame.packageId]),
    ).toEqual([
      [0, 1],
      [1, 2],
    ]);
    expect(
      queryNifiBatch([source], [signal], [signal.id]).map((row) => [
        row.status,
        row.value,
      ]),
    ).toEqual([
      ["ok", "41048"],
      ["absent", undefined],
    ]);
  });
  it("imports more than ten thousand NiFi datagrams without discarding the entire capture", () => {
    const tiny = nifi().slice(0, 40);
    new DataView(tiny.buffer).setUint16(33, 0);
    tiny.set([0xba, 0xbb, 0xbc], 37);
    const packet = network(tiny, { udp: true });
    const source = parseCapture(
      "large.pcap",
      pcap(Array.from({ length: 10001 }, () => packet)),
    );
    expect(source.error).toBeUndefined();
    expect(source.frames).toHaveLength(10001);
  });
  it.runIf(
    !!process.env.SENDP_ZSQ_PCAP && !!process.env.SENDP_NIFI_CATALOG_JSON,
  )(
    "checks the supplied zsq capture: train 0002, package 1, VID 30000100910",
    () => {
      const input = new Uint8Array(readFileSync(process.env.SENDP_ZSQ_PCAP!));
      const catalog = JSON.parse(
        readFileSync(process.env.SENDP_NIFI_CATALOG_JSON!, "utf8"),
      ) as Pma8tSignal[];
      const definition = catalog.find((entry) => entry.id === "30000100910")!;
      expect(definition).toMatchObject({
        kind: "BOOLEAN1",
        offset: 91,
        bit: 0,
        packageId: "1",
      });
      const source = parsePacketSource({ name: "zsq.pcap", bytes: input });
      expect(source.error).toBeUndefined();
      expect(source.frames).toHaveLength(22572);
      const matched = {
        ...source,
        frames: source.frames.filter(
          (frame) => frame.train === "0002" && frame.frameSerialId === 0,
        ),
      };
      const rows = queryNifiBatch([matched], [definition], [definition.id]);
      expect(rows).toHaveLength(76);
      expect(rows.every((row) => row.value === "0")).toBe(true);
      expect(rows[0].timestamp).toBe("2026-12-28 15:32:35.270");
      expect(rows.at(-1)?.timestamp).toBe("2026-12-28 15:33:13.056");
      const records = rows.map((row, i) => {
        const frame = matched.frames[i],
          locations = captureLocations(frame, row.offset!, row.width!);
        expect(locations).toHaveLength(1);
        expect(input[locations[0].fileOffset]).toBe(0);
        return {
          file: "zsq.pcap",
          train: frame.train,
          packageId: frame.packageId,
          vid: row.vid,
          name: definition.description,
          timestamp: row.timestamp,
          value: row.value!,
          byteOffset: row.offset!,
          bit: definition.bit,
          rawHex: row.hex!,
          capturePacket: locations[0].packetNumber,
          pcapOffset: locations[0].fileOffset,
          pcapOffsetHex:
            "0x" + locations[0].fileOffset.toString(16).toUpperCase(),
        };
      });
      expect(records[0]).toMatchObject({
        capturePacket: 74,
        pcapOffset: 91459,
        rawHex: "00",
      });
      if (process.env.SENDP_ZSQ_REPORT_DIR) {
        const output = process.env.SENDP_ZSQ_REPORT_DIR;
        mkdirSync(output, { recursive: true });
        writeFileSync(
          `${output}/results.json`,
          JSON.stringify(records, null, 2) + "\n",
        );
        const labels = [
          "文件",
          "车号",
          "包ID",
          "VID",
          "信号",
          "报文时间",
          "解析值",
          "报文字节偏移",
          "bit",
          "原始HEX",
          "抓包序号",
          "PCAP字节偏移",
          "PCAP十六进制偏移",
        ];
        const csv = [labels, ...records.map((row) => Object.values(row))]
          .map((row) =>
            row
              .map((cell) => '"' + String(cell).replaceAll('"', '""') + '"')
              .join(","),
          )
          .join("\r\n");
        writeFileSync(
          `${output}/train0002-package1-30000100910.csv`,
          "\ufeff" + csv + "\r\n",
        );
      }
    },
  );
  it("auto-detects captures inside ZIP entries and isolates malformed files", () => {
    expect(
      parsePacketSource({
        name: "batch.zip/no-extension",
        bytes: pcap([network(nifi())]),
      }).frames,
    ).toHaveLength(1);
    expect(
      parsePacketSource({
        name: "wrong.pcapng",
        bytes: new Uint8Array([1, 2, 3]),
      }).error,
    ).toContain("文件头");
    const bad = pcapng([network(nifi())]);
    new DataView(bad.buffer).setUint32(4, 0xfffffffc, true);
    expect(
      parsePacketSource({ name: "bad.pcapng", bytes: bad }).error,
    ).toContain("块长度");
  });
});
