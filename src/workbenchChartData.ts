import type { NetworkEvent, Packet } from "./types";

export type ByteSegment = {
  id: string | null;
  name: string;
  offset: number;
  length: number;
};

export function packetByteSegments(packet: Packet): ByteSegment[] {
  const segments: ByteSegment[] = packet.spans
    .filter((span) => span.length > 0)
    .map(({ id, name, offset, length }) => ({ id, name, offset, length }));
  const last = segments.at(-1);
  const fieldsEnd = last ? last.offset + last.length : 0;
  if (fieldsEnd < packet.bytes.length) {
    segments.push({
      id: null,
      name: "追加结尾",
      offset: fieldsEnd,
      length: packet.bytes.length - fieldsEnd,
    });
  }
  return segments;
}

export const TRAFFIC_WINDOW_SECONDS = 60;
const HISTORY_SIZE = TRAFFIC_WINDOW_SECONDS + 1;

export type TrafficSample = {
  second: number;
  tx: number;
  rx: number;
};
export type TrafficHistory = (TrafficSample | undefined)[];

export function recordTraffic(
  history: TrafficHistory,
  event: Pick<NetworkEvent, "timestamp" | "kind" | "bytes">,
) {
  if ((event.kind !== "tx" && event.kind !== "rx") || !event.bytes.length)
    return;
  const second = Math.floor(event.timestamp / 1000);
  const index = second % HISTORY_SIZE;
  let sample = history[index];
  if (sample && sample.second > second) return;
  if (sample?.second !== second) {
    sample = { second, tx: 0, rx: 0 };
    history[index] = sample;
  }
  sample[event.kind] += event.bytes.length;
}

export function trafficSamples(
  history: TrafficHistory | undefined,
  currentSecond: number,
): TrafficSample[] {
  if (!history?.length) return [];
  const first = currentSecond - TRAFFIC_WINDOW_SECONDS;
  const samples = Array.from({ length: TRAFFIC_WINDOW_SECONDS }, (_, i) => {
    const second = first + i;
    const sample = history[second % HISTORY_SIZE];
    return sample?.second === second ? { ...sample } : { second, tx: 0, rx: 0 };
  });
  return samples.some(({ tx, rx }) => tx || rx) ? samples : [];
}

export function rateMaximum(samples: TrafficSample[]) {
  const peak = Math.max(1, ...samples.flatMap(({ tx, rx }) => [tx, rx]));
  const magnitude = 10 ** Math.floor(Math.log10(peak));
  return (
    ([1, 2, 5, 10].find((step) => peak <= step * magnitude) ?? 10) * magnitude
  );
}

export function formatRate(rate: number) {
  if (rate >= 1024 ** 2) return `${(rate / 1024 ** 2).toFixed(1)} MiB/s`;
  if (rate >= 1024) return `${(rate / 1024).toFixed(1)} KiB/s`;
  return `${Number(rate.toFixed(1))} B/s`;
}
