import { actualSignalValue } from "./projectModel";
import type { CaseSignal } from "./projectModel";
import type { NetworkEvent, Span } from "./types";

export const SIGNAL_TRACE_WINDOW_MS = 60_000;
export const SIGNAL_TRACE_BUCKET_MS = 100;
export const SIGNAL_TRACE_MAX_FRAMES = 600;
export const SIGNAL_TRACE_BUDGET = 16 * 1024 * 1024;
export type SignalFrame = {
  id: number;
  timestamp: number;
  bytes: Uint8Array;
  spans: Span[];
  cost: number;
};
export type SignalHistory = {
  frames: SignalFrame[];
  truncated: boolean;
  revision: number;
};
export const newSignalHistory = (): SignalHistory => ({
  frames: [],
  truncated: false,
  revision: 0,
});

function spanCost(spans: Span[]): number {
  return spans.reduce(
    (sum, span) =>
      sum +
      96 +
      (span.id.length + span.name.length) * 2 +
      spanCost(span.children ?? []),
    0,
  );
}

// Raw snapshots allow signals chosen after a run to be plotted without decoding all 24,595 signals on every TX.
export class SignalTracePool {
  private entries = new Map<
    number,
    { history: SignalHistory; frame: SignalFrame }
  >();
  private serial = 0;
  bytesUsed = 0;
  constructor(private budget = SIGNAL_TRACE_BUDGET) {}
  private remove(
    history: SignalHistory,
    frame: SignalFrame,
    truncated = false,
  ) {
    if (!this.entries.delete(frame.id)) return;
    this.bytesUsed -= frame.cost;
    const index = history.frames.indexOf(frame);
    if (index >= 0) history.frames.splice(index, 1);
    history.truncated ||= truncated;
    history.revision++;
  }
  clear(history: SignalHistory) {
    for (const frame of [...history.frames]) this.remove(history, frame);
    history.truncated = false;
  }
  record(
    history: SignalHistory,
    event: Pick<NetworkEvent, "kind" | "timestamp" | "bytes" | "spans">,
  ) {
    if (
      event.kind !== "tx" ||
      !event.spans ||
      !event.bytes.length ||
      !Number.isFinite(event.timestamp)
    )
      return;
    const previous = history.frames.at(-1);
    if (previous && event.timestamp < previous.timestamp) return;
    const cost = event.bytes.length + spanCost(event.spans) + 256;
    if (cost > this.budget) {
      history.truncated = true;
      history.revision++;
      return;
    }
    if (
      previous &&
      Math.floor(previous.timestamp / SIGNAL_TRACE_BUCKET_MS) ===
        Math.floor(event.timestamp / SIGNAL_TRACE_BUCKET_MS)
    )
      this.remove(history, previous);
    while (
      history.frames[0] &&
      (event.timestamp - history.frames[0].timestamp > SIGNAL_TRACE_WINDOW_MS ||
        history.frames.length >= SIGNAL_TRACE_MAX_FRAMES)
    )
      this.remove(history, history.frames[0]);
    while (this.bytesUsed + cost > this.budget && this.entries.size) {
      const oldest = this.entries.values().next().value!;
      this.remove(oldest.history, oldest.frame, true);
    }
    const frame: SignalFrame = {
      id: ++this.serial,
      timestamp: event.timestamp,
      bytes: Uint8Array.from(event.bytes),
      spans: event.spans,
      cost,
    };
    history.frames.push(frame);
    history.revision++;
    this.entries.set(frame.id, { history, frame });
    this.bytesUsed += cost;
  }
}

export const isNumericSignal = (signal: CaseSignal) =>
  (!!signal.pma && signal.kind !== "STRING") ||
  /^(?:[ui](?:8|16|32|64)|f(?:32|64))$/.test(signal.kind);
export type SignalPoint = {
  timestamp: number;
  value: number | null;
  display: string;
};
export function decodeSignalTrace(
  history: SignalHistory | undefined,
  signal: CaseSignal,
): SignalPoint[] {
  return (history?.frames ?? []).map((frame) => {
    const display = actualSignalValue(frame.bytes, frame, signal);
    const numeric = Number(display);
    const integer = signal.pma
      ? !signal.kind.startsWith("REAL") && !display.includes(".")
      : /^[ui]/.test(signal.kind);
    return {
      timestamp: frame.timestamp,
      display,
      value:
        display.trim() !== "" &&
        Number.isFinite(numeric) &&
        (!integer || Number.isSafeInteger(numeric))
          ? numeric
          : null,
    };
  });
}
export function traceGapMs(
  frames: readonly { timestamp: number }[],
  intervalMs: number,
) {
  const intervals: number[] = [];
  for (let i = 1; i < frames.length; i++) {
    const elapsed = frames[i].timestamp - frames[i - 1].timestamp;
    if (elapsed > 0) intervals.push(elapsed);
  }
  // A single pause is not enough evidence to establish a slower sampling rate.
  intervals.sort((a, b) => a - b);
  const observed =
    intervals.length >= 2
      ? intervals[Math.floor((intervals.length - 1) / 2)]
      : 0;
  return Math.max(1500, intervalMs * 2.5, observed * 2.5);
}

export function traceSegments(points: SignalPoint[], gapMs: number) {
  const segments: SignalPoint[][] = [];
  for (const point of points) {
    if (point.value === null) {
      if (segments.at(-1)?.length) segments.push([]);
      continue;
    }
    const segment = segments.at(-1);
    if (!segment || !segment.length) {
      if (segment) segment.push(point);
      else segments.push([point]);
    } else if (point.timestamp - segment.at(-1)!.timestamp > gapMs)
      segments.push([point]);
    else segment.push(point);
  }
  return segments.filter((segment) => segment.length > 0);
}
export function traceDomain(
  points: SignalPoint[],
  boolean: boolean,
  defaultValue?: number,
) {
  if (boolean) return { min: 0, max: 1 };
  const values = points.flatMap((point) =>
    point.value === null ? [] : [point.value],
  );
  if (
    defaultValue !== undefined &&
    Number.isFinite(defaultValue) &&
    Math.abs(defaultValue) <= Number.MAX_SAFE_INTEGER
  )
    values.push(defaultValue);
  if (!values.length) return { min: 0, max: 1 };
  const min = Math.min(...values),
    max = Math.max(...values),
    scale = Math.max(1, Math.abs(min), Math.abs(max));
  const pad = Math.max(
    (max / scale - min / scale) * 0.08 * scale,
    scale * 0.02,
    1,
  );
  return {
    min: Math.max(-Number.MAX_VALUE, min - pad),
    max: Math.min(Number.MAX_VALUE, max + pad),
  };
}
