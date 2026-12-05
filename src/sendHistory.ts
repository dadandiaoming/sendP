import { validatePointSource } from "./pointTables";
import type { PointTableSource } from "./pointTables";
import type { Connection, NetworkEvent, Payload } from "./types";
export const HISTORY_KEY = "sendp.history.v1";
export const HISTORY_BUDGET = 4 * 1024 * 1024;
export type HistoryMeta = {
  id: string;
  projectId: string;
  connectionId: string;
  connection: string;
  source: "case" | "debug" | "reply" | "replay";
  caseName?: string;
  trainNumber?: string;
  transmitFormat?: Connection["transmitFormat"];
  profile?: string;
  signalTable?: PointTableSource;
  pmaHeaderRevision?: 1;
  payload?: Payload;
};
export type SendHistoryEntry = HistoryMeta & {
  time: number;
  firstTime: number;
  writes: number;
  wireBase64: string;
  wireLength: number;
};
export function bytesBase64(bytes: readonly number[] | Uint8Array): string {
  let text = "";
  for (let i = 0; i < bytes.length; i += 8192)
    text += String.fromCharCode(...bytes.slice(i, i + 8192));
  return btoa(text);
}
export function base64Bytes(text: string): number[] {
  return Array.from(atob(text), (c) => c.charCodeAt(0));
}
export function originalHistoryBytes(entry: SendHistoryEntry): number[] {
  const wire = base64Bytes(entry.wireBase64);
  if (entry.transmitFormat !== "base64-line") return wire;
  const text = new TextDecoder().decode(new Uint8Array(wire));
  if (!text.endsWith("\n"))
    throw new Error("历史网络记录缺少 Base64 行结束符。");
  return base64Bytes(text.slice(0, -1).replace(/\r$/, ""));
}
export function appendHistory(
  entries: SendHistoryEntry[],
  meta: HistoryMeta,
  event: NetworkEvent,
  count = 1,
): SendHistoryEntry[] {
  if (event.kind !== "tx" || !event.bytes.length) return entries;
  const previous = entries.find((e) => e.id === meta.id);
  if (previous && event.timestamp < previous.time) return entries;
  const next: SendHistoryEntry = {
    ...meta,
    payload:
      previous?.payload ??
      (meta.payload ? structuredClone(meta.payload) : undefined),
    firstTime: previous?.firstTime ?? event.timestamp,
    time: event.timestamp,
    writes: (previous?.writes ?? 0) + count,
    wireBase64: bytesBase64(event.bytes),
    wireLength: event.bytes.length,
  };
  if (JSON.stringify(next).length * 2 > HISTORY_BUDGET) delete next.payload;
  const result = [next, ...entries.filter((e) => e.id !== next.id)]
    .sort((a, b) => b.time - a.time)
    .slice(0, 50);
  // JSON storage budget is conservatively measured as UTF-16, matching localStorage strings.
  while (
    result.length > 1 &&
    JSON.stringify(result).length * 2 > HISTORY_BUDGET
  )
    result.pop();
  return result;
}
export function readHistory(text: string | null): SendHistoryEntry[] {
  if (!text) return [];
  if (text.length > 8 * 1024 * 1024) throw new Error("发送历史文件过大。");
  const rows: unknown = JSON.parse(text);
  if (!Array.isArray(rows) || rows.length > 50)
    throw new Error("发送历史格式无效。");
  return rows.map((v) => {
    if (
      !v ||
      typeof v !== "object" ||
      ![
        "id",
        "projectId",
        "connectionId",
        "connection",
        "source",
        "wireBase64",
      ].every((k) => typeof v[k] === "string") ||
      !Number.isFinite(v.time) ||
      !Number.isSafeInteger(v.writes) ||
      v.writes < 1 ||
      !Number.isSafeInteger(v.wireLength) ||
      v.wireLength < 1 ||
      v.wireLength > 1398105 ||
      v.wireBase64.length > 1864140
    )
      throw new Error("发送历史记录无效。");
    if (v.signalTable !== undefined) validatePointSource(v.signalTable);
    if (base64Bytes(v.wireBase64).length !== v.wireLength)
      throw new Error("发送历史字节长度不一致。");
    return v as SendHistoryEntry;
  });
}
