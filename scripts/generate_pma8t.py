"""Build the PMA8T preset from the user-supplied workbook using openpyxl."""
import argparse
import hashlib
import json
from collections import Counter
from pathlib import Path

from openpyxl import load_workbook

parser = argparse.ArgumentParser()
parser.add_argument("workbook", type=Path)
parser.add_argument("--output", type=Path, default=Path("src/pma8t"))
args = parser.parse_args()
workbook = load_workbook(args.workbook, read_only=True, data_only=True)
payload_size = 13904
payload = bytearray(payload_size)
assigned = {}
conflicts = []
fallbacks = []
signals = []
widths = {"BOOLEAN1": 1, "UNSIGNED8": 1, "UNSIGNED16": 2,
          "UNSIGNED32": 4, "INTEGER8": 1, "INTEGER16": 2}

for excel_row, row in enumerate(workbook["全量表"].iter_rows(min_row=2, max_col=15, values_only=True), 2):
    if row[12] is None:
        continue
    vid, project, system, flow, port, inner, name, description, note, car, pack, default, kind, offset, bit = row
    kind = str(kind).strip().upper()
    offset, bit = int(offset), int(bit)
    width = widths[kind]
    relative = offset - 35
    if int(pack) != 1 or relative < 0 or relative + width > payload_size:
        raise ValueError(f"Unsupported point at Excel row {excel_row}")
    try:
        raw = str(default).strip()
        value = int(raw, 16) if raw.lower().startswith("0x") else int(raw)
        if kind == "BOOLEAN1":
            if value not in (0, 1) or not 0 <= bit <= 7:
                raise ValueError("Invalid boolean")
            encoded = bytes([value << bit])
        else:
            encoded = value.to_bytes(width, "big", signed=kind.startswith("INTEGER"))
    except (ValueError, OverflowError):
        value = 0
        encoded = bytes(width)
        fallbacks.append({"row": excel_row, "default": str(default)})
    for index, byte in enumerate(encoded):
        position = relative + index
        mask = 1 << bit if kind == "BOOLEAN1" else 255
        for shift in range(8):
            if not mask & (1 << shift):
                continue
            key = (position, shift)
            new = bool(byte & (1 << shift))
            if key in assigned and assigned[key][0] != new:
                conflicts.append({"row": excel_row, "previousRow": assigned[key][1], "offset": position + 35, "bit": shift})
            assigned[key] = (new, excel_row)
        payload[position] = (payload[position] & (255 ^ mask)) | (byte & mask)
    signals.append({
        "id": str(vid), "row": excel_row, "system": str(system or ""),
        "car": str(car or ""), "port": str(port or ""), "name": str(name or ""),
        "description": str(description or ""), "note": str(note or ""),
        "kind": kind, "offset": offset, "bit": bit,
    })

def field(id, name, kind, value="", **settings):
    result = dict(id=id, name=name, kind=kind, value=value, enabled=True,
                  endian="be", encoding="ascii", size=None, pad=0, truncate=False,
                  repeat="1", condition=None, children=[], range=[], offset=0, crc=None)
    result.update(settings)
    return result

template = {
    "id": "sendp-pma8t-full-v08", "profile": "pma8t-v08",
    "name": "PMA8T 全量数据 v0.8", "pmaHeaderRevision": 1,
    "description": "24595 信号 · 13904 字节载荷（待样帧核对）· CRC 0000 占位",
    "fields": [
        field("head", "包头", "hex", "AA AB AC"),
        field("type", "全量报文类型", "hex", "00 00 32"),
        field("project", "项目号", "string", "PMA8T", size=6, padSide="start"),
        field("train-prefix", "列车编号前导零", "hex", "00 00"),
        field("train", "列车编号", "string", "${trainNumber}", size=4, pad=48, padSide="start"),
        field("carriage", "车厢编号", "u8", "${carriage}"),
        field("message-id", "预留19–22（messageId）", "u32", "11"),
        field("frame-index", "预留23（分包序号）", "u8", "10"),
        field("frame-count", "预留24（totalFrames）", "u8", "0"),
        field("clock", "毫秒级时间", "datetime8", datetime={"offsetMinutes": 480, "millisEncoding": "split100"}),
        field("length", "载荷长度", "length", size=2, range=["payload"]),
        field("payload", "全量载荷", "hex", payload.hex(" ").upper()),
        field("crc", "CRC（待确认，当前手填）", "hex", "${crcHex}", size=2),
        field("tail", "包尾", "hex", "BA BB BC"),
    ],
    "variables": {"trainNumber": "1106", "carriage": "1", "crcHex": "00 00"},
}
args.output.mkdir(parents=True, exist_ok=True)
(args.output / "template.json").write_text(json.dumps(template, ensure_ascii=False, indent=2) + "\n")
(args.output / "signals.json").write_text(json.dumps(signals, ensure_ascii=False, separators=(",", ":")))
summary = {
    "source": args.workbook.name, "sha256": hashlib.sha256(args.workbook.read_bytes()).hexdigest(),
    "signalCount": len(signals), "payloadBytes": payload_size, "frameBytes": payload_size + 40,
    "types": dict(Counter(signal["kind"] for signal in signals)),
    "fallbackCount": len(fallbacks), "fallbacks": fallbacks, "conflicts": conflicts,
    "defaultsPolicy": "Valid numeric defaults. Unknown or empty defaults and unassigned bytes use zero. Shared bits use workbook row order, last row wins.",
}
(args.output / "summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n")
print(json.dumps({k: v for k, v in summary.items() if k not in ("fallbacks", "conflicts")}, ensure_ascii=False))
print("default conflicts", len(conflicts))
workbook.close()
