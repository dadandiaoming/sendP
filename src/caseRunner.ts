import { kafkaPassword } from "./kafkaCredentials";
import type {
  Connection,
  NetworkEvent,
  Packet,
  Payload,
  Template,
} from "./types";
import {
  buildCasePayload,
  buildKafkaCasePayload,
  caseKey,
} from "./projectModel";
import type { CaseSignal, SendCase } from "./projectModel";
import { recordTraffic } from "./workbenchChartData";
import type { TrafficHistory } from "./workbenchChartData";
import { newSignalHistory, SignalTracePool } from "./signalTrace";
import type { SignalHistory } from "./signalTrace";
import { scenarioDuration } from "./simulation";

export type CaseStatus =
  | "starting"
  | "waiting"
  | "running"
  | "stopping"
  | "completed"
  | "stopped"
  | "failed";
export const caseStatusNames: Record<CaseStatus | "idle", string> = {
  idle: "未运行",
  starting: "连接中",
  waiting: "等待客户端",
  running: "运行中",
  stopping: "停止中",
  completed: "已完成",
  stopped: "已停止",
  failed: "失败",
};
export const isCaseActive = (run?: Pick<CaseRun, "status">) =>
  !!run && ["starting", "waiting", "running", "stopping"].includes(run.status);
const canSend = (run: CaseRun) =>
  isCaseActive(run) && run.status !== "stopping";
const signalIndexes = new WeakMap<CaseSignal[], Map<string, CaseSignal>>();
function signalIndex(definitions: CaseSignal[]) {
  let index = signalIndexes.get(definitions);
  if (!index) {
    index = new Map(definitions.map((s) => [s.key, s]));
    signalIndexes.set(definitions, index);
  }
  return index;
}
export type FrameRateSample = {
  second: number;
  tx: number;
  rx: number;
};
const FRAME_RATE_SLOTS = 16;
function recordFrameCount(
  history: (FrameRateSample | undefined)[],
  timestamp: number,
  kind: "tx" | "rx",
) {
  const second = Math.floor(timestamp / 1000);
  const slot = second % FRAME_RATE_SLOTS;
  const cur = history[slot];
  if (cur && cur.second > second) return;
  if (cur?.second !== second) {
    history[slot] = {
      second,
      tx: kind === "tx" ? 1 : 0,
      rx: kind === "rx" ? 1 : 0,
    };
  } else {
    cur[kind] += 1;
  }
}
export type CaseRun = {
  fleetTrain?: string;
  lastElapsedMs?: number;
  notBefore?: number;
  stopAt?: number;
  targets?: CaseRun[];
  id: string;
  key: string;
  connection: Connection;
  item: SendCase;
  template: Template;
  definitions: CaseSignal[];
  signalIndex: Map<string, CaseSignal>;
  packet?: Packet;
  status: CaseStatus;
  startedAt: number;
  endedAt?: number;
  tx: number;
  rx: number;
  txBytes: number;
  rxBytes: number;
  errors: number;
  reconnects?: number;
  lastBytes: number[];
  messages?: { kind: string; timestamp: number; text: string }[];
  payload?: Payload;
  lastTxAt?: number;
  lastRxAt?: number;
  frameRates?: (FrameRateSample | undefined)[];
  message: string;
  events: Pick<NetworkEvent, "timestamp" | "kind" | "message" | "peer">[];
  traffic: TrafficHistory;
  signalHistory: SignalHistory;
};
export function targetKey(run: CaseRun) {
  return run.fleetTrain
    ? JSON.stringify([run.connection.id, run.fleetTrain])
    : run.connection.id;
}
export function targetName(run: CaseRun) {
  return run.fleetTrain
    ? `${run.fleetTrain} · ${run.connection.name}`
    : run.connection.name;
}
export type RunTiming = Pick<CaseRun, "fleetTrain" | "notBefore" | "stopAt">;

function formatKafkaLogPreview(
  bytes: number[],
  selectedSignals: CaseSignal[],
): string {
  if (bytes.length <= 65536) {
    return new TextDecoder().decode(new Uint8Array(bytes));
  }
  try {
    const parsed = JSON.parse(
      new TextDecoder().decode(new Uint8Array(bytes)),
    ) as {
      packKey?: unknown;
      signals?: Record<string, unknown>;
      time?: unknown;
      train_id?: unknown;
      p_id?: unknown;
    };
    if (parsed && typeof parsed === "object" && parsed.signals) {
      const entries = Object.entries(parsed.signals);
      const picked: Record<string, unknown> = {};
      for (const sig of selectedSignals) {
        const vid = sig.pma?.id ?? sig.field?.id ?? sig.key;
        if (Object.hasOwn(parsed.signals, vid))
          picked[vid] = parsed.signals[vid];
      }
      for (const [k, v] of entries) {
        if (Object.keys(picked).length >= 24) break;
        if (!Object.hasOwn(picked, k)) picked[k] = v;
      }
      return (
        JSON.stringify(
          {
            packKey: parsed.packKey,
            signals: picked,
            time: parsed.time,
            train_id: parsed.train_id,
            p_id: parsed.p_id,
          },
          null,
          2,
        ) +
        `\n（Kafka 全量消息共 ${entries.length.toLocaleString()} 个 VID · ${(bytes.length / 1024).toFixed(1)} KiB，已展示已选及前 24 个信号）`
      );
    }
  } catch {
    // Fall back to byte prefix preview below.
  }
  return (
    new TextDecoder().decode(new Uint8Array(bytes.slice(0, 65536))) +
    "\n（仅展示前 64 KiB）"
  );
}
export type CaseInvoke = <T = unknown>(
  command: string,
  args?: Record<string, unknown>,
) => Promise<T>;
export class CaseRunner {
  private signalTraces = new SignalTracePool();
  readonly runs: Record<string, CaseRun> = {};
  private sessions = new Map<string, CaseRun>();
  private pending = new Map<string, () => Promise<void>>();
  ready = false;
  active = true;
  constructor(
    private invoke: CaseInvoke,
    private touch: () => void = () => {},
  ) {}
  private close(run: CaseRun) {
    return this.invoke("close_connection", { id: run.id }).catch((error) => {
      run.message = `关闭连接失败：${String(error)}`;
      this.touch();
    });
  }
  receive(event: NetworkEvent) {
    const run = this.sessions.get(event.connectionId);
    if (!run) return;
    if (event.kind !== "tx" && event.kind !== "rx")
      run.events = [
        ...run.events.slice(-99),
        {
          timestamp: event.timestamp,
          kind: event.kind,
          message: event.message,
          peer: event.peer,
        },
      ];
    if (event.kind === "tx" || event.kind === "rx") {
      if (
        run.item.jsonText !== undefined ||
        run.payload?.mode === "kafka-signals" ||
        run.connection.protocol === "kafka"
      ) {
        const text =
          run.payload?.mode === "kafka-signals"
            ? formatKafkaLogPreview(event.bytes, run.definitions)
            : new TextDecoder().decode(
                new Uint8Array(event.bytes.slice(0, 65536)),
              ) + (event.bytes.length > 65536 ? "\n（仅展示前 64 KiB）" : "");
        run.messages = [
          ...(run.messages ?? []).slice(-19),
          {
            kind: event.kind,
            timestamp: event.timestamp,
            text,
          },
        ];
      }
      run.tx = Math.max(run.tx, event.tx);
      run.rx = Math.max(run.rx, event.rx);
      run.txBytes = Math.max(run.txBytes, event.txBytes);
      run.rxBytes = Math.max(run.rxBytes, event.rxBytes);
      recordTraffic(run.traffic, event);
      if (!run.frameRates) run.frameRates = [];
      recordFrameCount(run.frameRates, event.timestamp, event.kind);
      if (event.kind === "tx") {
        run.lastTxAt = Math.max(run.lastTxAt ?? 0, event.timestamp);
      } else {
        run.lastRxAt = Math.max(run.lastRxAt ?? 0, event.timestamp);
      }
      if (
        event.kind === "tx" &&
        (event.spans ||
          run.item.jsonText !== undefined ||
          run.payload?.mode === "kafka-signals") &&
        event.timestamp >= (run.lastTxAt ?? 0)
      ) {
        const packetBytes = event.packetBytes ?? event.bytes;
        run.lastBytes = packetBytes;
        run.lastTxAt = event.timestamp;
        run.lastElapsedMs = event.elapsedMs;
        run.packet = { bytes: packetBytes, hex: "", spans: event.spans ?? [] };
        this.signalTraces.record(run.signalHistory, {
          ...event,
          bytes: packetBytes,
        });
      }
    }
    if (isCaseActive(run)) {
      if (
        event.kind === "listening" &&
        run.connection.protocol === "tcp-server"
      ) {
        run.status = "waiting";
        run.message = "已监听，客户端接入后开始发送。";
      }
      if (event.kind === "connected" || event.kind === "peer-open") {
        const launch = this.pending.get(run.id);
        this.pending.delete(run.id);
        if (launch) void launch();
      }
      if (event.kind === "job-start" && run.status !== "stopping") {
        run.status = "running";
        run.message = event.message || "发送任务已启动。";
      }
      if (event.kind === "reconnecting") {
        run.reconnects = (run.reconnects ?? 0) + 1;
        run.message = "连接中断，正在重连。";
      }
      if (event.kind === "waiting-reply") run.message = event.message;
      if (event.kind === "error") {
        run.errors++;
        run.message = event.message;
        if (!(
          run.connection.reconnect &&
          run.status === "starting" &&
          this.pending.has(run.id)
        )) {
          run.status = "failed";
          run.endedAt = Date.now();
          this.pending.delete(run.id);
          void this.close(run);
        }
      }
      if (event.kind === "job-stop" || event.kind === "schedule-end") {
        run.status = run.status === "stopping" ? "stopped" : "completed";
        run.message = event.message;
        run.endedAt = Date.now();
        this.pending.delete(run.id);
        void this.close(run);
      }
      if (event.kind === "closed" && run.status !== "stopping") {
        run.status = "failed";
        run.message ||= "连接已关闭。";
        run.endedAt = Date.now();
        this.pending.delete(run.id);
      }
    }
    this.touch();
    return run;
  }
  async start(
    projectId: string,
    item: SendCase,
    template: Template,
    connection: Connection,
    definitions: CaseSignal[],
    timing: RunTiming = {},
    prepared?: Payload,
  ) {
    if (!this.ready) throw new Error("请在桌面端等待网络引擎就绪。");
    const key = caseKey(projectId, item.id);
    if (isCaseActive(this.runs[key])) return;
    const payload =
      prepared ??
      (connection.protocol === "kafka"
        ? buildKafkaCasePayload(template, item, definitions, connection)
        : buildCasePayload(template, item, definitions));
    if (connection.protocol === "websocket" && payload.mode !== "json")
      throw new Error("WebSocket 用例请选择 JSON 消息模式。");
    if (
      connection.protocol === "kafka" &&
      payload.mode !== "kafka-signals" &&
      payload.mode !== "json"
    )
      throw new Error("Kafka 地址仅支持发送全量表信号 JSON 或 JSON 消息。");
    this.forget(key);
    const run: CaseRun = {
      ...timing,
      id: `case/${key}/${crypto.randomUUID()}`,
      key,
      connection: structuredClone(connection),
      item: structuredClone(item),
      template: structuredClone(template),
      definitions:
        item.jsonText !== undefined
          ? []
          : definitions.filter((s) => Object.hasOwn(item.signals, s.key)),
      signalIndex: signalIndex(item.jsonText !== undefined ? [] : definitions),
      status: "starting",
      startedAt: Date.now(),
      tx: 0,
      rx: 0,
      txBytes: 0,
      rxBytes: 0,
      errors: 0,
      reconnects: 0,
      lastBytes: [],
      frameRates: [],
      payload: structuredClone(payload),
      message:
        timing.notBefore && timing.notBefore > Date.now()
          ? "等待列车错峰启动。"
          : "正在校验报文并建立连接。",
      events: [],
      traffic: [],
      signalHistory: newSignalHistory(),
    };
    this.runs[key] = run;
    this.sessions.set(run.id, run);
    this.touch();
    const fail = (error: unknown) => {
      if (!isCaseActive(run) || run.status === "stopping") return;
      run.status = "failed";
      run.message = String(error);
      run.errors++;
      run.endedAt = Date.now();
      this.pending.delete(run.id);
      this.touch();
      void this.close(run);
    };
    try {
      run.packet =
        payload.mode === "json"
          ? {
              bytes: Array.from(new TextEncoder().encode(payload.value)),
              hex: "",
              spans: [],
            }
          : payload.mode === "kafka-signals"
            ? {
                bytes: await this.invoke<number[]>("preview_payload", {
                  payload,
                  sequence: 0,
                }),
                hex: "",
                spans: [],
              }
            : await this.invoke<Packet>("build_packet", {
                request: payload.packet,
                suffix: "",
              });
      if (!isCaseActive(run) || run.status === "stopping" || !this.active)
        return;
      this.pending.set(run.id, async () => {
        if (!isCaseActive(run) || run.status === "stopping") return;
        try {
          await this.invoke("start_job", {
            request: {
              id: run.id,
              peer: "",
              payload,
              count: run.item.count,
              intervalMs: run.item.intervalMs,
              ...(run.item.scenario && !run.item.scenario.repeat
                ? { durationMs: scenarioDuration(run.item.scenario) }
                : {}),
              ...(run.connection.protocol === "kafka" &&
              run.item.kafkaPartition !== undefined
                ? { kafkaPartition: run.item.kafkaPartition }
                : {}),
              frames: [],
            },
          });
          if (!canSend(run)) await this.close(run);
        } catch (error) {
          fail(error);
        }
      });
      await this.invoke("open_connection", {
        config: {
          ...run.connection,
          id: run.id,
          ...(connection.protocol === "kafka" &&
          connection.kafkaSecurityProtocol === "SASL_PLAINTEXT"
            ? { kafkaPassword: kafkaPassword(connection) }
            : {}),
        },
        ...(timing.notBefore !== undefined
          ? { notBefore: timing.notBefore }
          : {}),
        ...(timing.stopAt !== undefined ? { stopAt: timing.stopAt } : {}),
      });
      if (!canSend(run)) await this.close(run);
    } catch (error) {
      fail(error);
    }
  }
  forget(key: string) {
    const run = this.runs[key];
    if (!run || isCaseActive(run)) return;
    this.signalTraces.clear(run.signalHistory);
    this.sessions.delete(run.id);
    this.pending.delete(run.id);
    delete this.runs[key];
  }
  async stop(key: string) {
    const run = this.runs[key];
    if (!isCaseActive(run) || !run) return;
    this.pending.delete(run.id);
    run.status = "stopping";
    this.touch();
    try {
      await this.invoke("close_connection", { id: run.id });
      run.status = "stopped";
      run.message = "用户停止发送。";
      run.endedAt = Date.now();
    } catch (error) {
      run.status = "failed";
      run.message = String(error);
    }
    this.touch();
  }
  dispose() {
    this.ready = false;
    this.active = false;
    this.pending.clear();
    for (const key of Object.keys(this.runs))
      if (isCaseActive(this.runs[key])) void this.stop(key);
  }
}
