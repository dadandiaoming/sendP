import type { Pma8tSignal } from "./pma8tSignals";
import type { PointTable } from "./pointTables";

export function signalByteWidth(signal: Pma8tSignal) {
  return signal.kind === "BOOLEAN1"
    ? 1
    : Number(signal.kind.match(/\d+/)?.[0]) / 8;
}

type Occupant = { signal: Pma8tSignal; mask: number };
export function buildSignalByteMap(table: PointTable) {
  const bytes = new Map<number, Occupant[]>();
  for (const signal of table.signals) {
    const mask = signal.kind === "BOOLEAN1" ? 1 << signal.bit : 255;
    for (let i = 0; i < signalByteWidth(signal); i++) {
      const offset = signal.offset + i;
      const owners = bytes.get(offset) ?? [];
      owners.push({ signal, mask });
      bytes.set(offset, owners);
    }
  }
  const conflicts: number[] = [];
  let occupiedBits = 0;
  let conflictBits = 0;
  for (const [offset, owners] of bytes) {
    let used = 0;
    let overlap = 0;
    for (const { mask } of owners) {
      overlap |= used & mask;
      used |= mask;
    }
    for (let bit = 0; bit < 8; bit++) {
      if (used & (1 << bit)) occupiedBits++;
      if (overlap & (1 << bit)) conflictBits++;
    }
    if (overlap) conflicts.push(offset);
  }
  conflicts.sort((a, b) => a - b);
  return { bytes, conflicts, occupiedBits, conflictBits };
}

export function signalOwners(
  map: ReturnType<typeof buildSignalByteMap>,
  offset: number,
  bit?: number,
) {
  return (map.bytes.get(offset) ?? [])
    .filter(({ mask }) => bit === undefined || (mask & (1 << bit)) !== 0)
    .map(({ signal }) => signal);
}

export function signalPosition(signal: Pma8tSignal) {
  return signal.kind === "BOOLEAN1"
    ? `字节 ${signal.offset} / bit ${signal.bit}`
    : `字节 ${signal.offset}–${signal.offset + signalByteWidth(signal) - 1} · ${signalByteWidth(signal)} B`;
}
