import { CaseRunner, isCaseActive, targetName } from "./caseRunner";
import type { CaseInvoke, CaseRun, CaseStatus } from "./caseRunner";
import {
  buildCasePayload,
  buildKafkaCasePayload,
  caseConnectionIds,
  caseKey,
} from "./projectModel";
import type { CaseSignal, SendCase } from "./projectModel";
import type { Connection, NetworkEvent, Payload, Template } from "./types";
import { scheduleWindow, trainCase, validateFleetTargets } from "./simulation";
import type { TrafficHistory } from "./workbenchChartData";

type Group = {
  item: SendCase;
  keys: string[];
  stopping: boolean;
  starting: boolean;
  stoppedTrains: Set<string>;
};
type Snapshot = {
  projectId: string;
  item: SendCase;
  template: Template;
  targets: Connection[];
  definitions: CaseSignal[];
  trains: (string | undefined)[];
  payloads: Record<string, Payload>;
};
export type ScheduledCase = {
  startAt: number;
  stopAt?: number;
  connectionIds: string[];
};
export type ScheduleEvent = {
  key: string;
  timestamp: number;
  message: string;
  kind: "schedule";
};
export class MultiCaseRunner {
  readonly engine: CaseRunner;
  private groups = new Map<string, Group>();
  private plans = new Map<
    string,
    { window: ScheduledCase; snapshot: Snapshot }
  >();
  scheduleEvents: ScheduleEvent[] = [];
  get schedules(): Record<string, ScheduledCase> {
    return Object.fromEntries(
      Array.from(this.plans, ([key, plan]) => [key, plan.window]),
    );
  }
  private logSchedule(key: string, message: string) {
    this.scheduleEvents = [
      { key, timestamp: Date.now(), kind: "schedule" as const, message },
      ...this.scheduleEvents.slice(0, 99),
    ];
  }
  constructor(
    invoke: CaseInvoke,
    private changed: () => void = () => {},
  ) {
    this.engine = new CaseRunner(invoke);
  }
  set ready(value: boolean) {
    this.engine.ready = value;
  }
  set active(value: boolean) {
    this.engine.active = value;
  }
  receive(event: NetworkEvent) {
    const run = this.engine.receive(event);
    if (event.kind !== "tx" && event.kind !== "rx") this.changed();
    return run;
  }
  dispose() {
    this.plans.clear();
    for (const group of this.groups.values()) group.stopping = true;
    this.engine.dispose();
  }
  get runs(): Record<string, CaseRun> {
    return Object.fromEntries(
      [...this.groups].flatMap(([key, group]) => {
        const targets = group.keys
          .map((k) => this.engine.runs[k])
          .filter(Boolean);
        if (!targets.length) return [];
        const active = targets.filter(isCaseActive);
        const latest =
          targets
            .filter((r) => r.lastTxAt)
            .sort((a, b) => b.lastTxAt! - a.lastTxAt!)[0] ?? targets[0];
        let status: CaseStatus = "completed";
        if (group.stopping && (active.length || group.starting))
          status = "stopping";
        else if (active.some((r) => r.status === "running")) status = "running";
        else if (group.starting || active.some((r) => r.status === "starting"))
          status = "starting";
        else if (active.length) status = "waiting";
        else if (targets.some((r) => r.status === "failed")) status = "failed";
        else if (group.stopping || targets.some((r) => r.status === "stopped"))
          status = "stopped";
        const traffic: TrafficHistory = [];
        for (const target of targets)
          for (const sample of target.traffic)
            if (sample) {
              const index = sample.second % 61;
              if (!traffic[index] || traffic[index]!.second < sample.second)
                traffic[index] = { ...sample };
              else if (traffic[index]!.second === sample.second) {
                traffic[index]!.tx += sample.tx;
                traffic[index]!.rx += sample.rx;
              }
            }
        const totals = targets.reduce(
          (a, t) => ({
            tx: a.tx + t.tx,
            rx: a.rx + t.rx,
            txBytes: a.txBytes + t.txBytes,
            rxBytes: a.rxBytes + t.rxBytes,
            errors: a.errors + t.errors,
          }),
          { tx: 0, rx: 0, txBytes: 0, rxBytes: 0, errors: 0 },
        );
        const failed = targets.filter((r) => r.status === "failed");
        return [
          [
            key,
            {
              ...latest,
              ...totals,
              key,
              item: group.item,
              targets,
              traffic,
              status,
              startedAt: Math.min(...targets.map((r) => r.startedAt)),
              endedAt: isCaseActive({ status })
                ? undefined
                : Math.max(...targets.map((r) => r.endedAt ?? r.startedAt)),
              message: `${group.item.fleet ? new Set(targets.map((t) => t.fleetTrain)).size + " 列车 · " + targets.length + " 个连接" : targets.length + " 个地址"} · ${active.length} 个执行中${
                failed.length
                  ? ` · ${failed.length} 个失败：${failed
                      .slice(0, 3)
                      .map((r) => `${targetName(r)}：${r.message}`)
                      .join("；")}`
                  : ` · ${latest.message}`
              }`,
              events: targets
                .flatMap((r) =>
                  r.events.map((e) => ({
                    ...e,
                    message: `${targetName(r)} · ${e.message}`,
                  })),
                )
                .sort((a, b) => a.timestamp - b.timestamp)
                .slice(-100),
            } satisfies CaseRun,
          ],
        ];
      }),
    );
  }
  private prepare(
    projectId: string,
    item: SendCase,
    template: Template,
    connections: Connection[],
    definitions: CaseSignal[],
  ): Snapshot {
    if (!this.engine.ready || !this.engine.active)
      throw new Error("请在桌面端等待网络引擎就绪。");
    const ids = caseConnectionIds(item);
    if (
      !ids.length ||
      ids.length !== new Set(ids).size ||
      ids.some((id) => !connections.some((c) => c.id === id))
    )
      throw new Error("请选择至少一个有效的项目通信地址。");
    const targets = ids.map((id) => connections.find((c) => c.id === id)!);
    if (
      item.jsonText === undefined &&
      targets.some((c) => c.protocol === "websocket")
    )
      throw new Error("WebSocket 用例请选择 JSON 消息模式。");
    const payloads: Record<string, Payload> = {};
    let binaryPayload: Payload | undefined;
    for (const target of targets) {
      if (target.protocol === "kafka") {
        payloads[target.id] = buildKafkaCasePayload(
          template,
          item,
          definitions,
          target,
        );
      } else {
        binaryPayload ??= buildCasePayload(template, item, definitions);
        payloads[target.id] = binaryPayload;
      }
    }
    const trains = item.fleet
      ? validateFleetTargets(item.fleet, targets)
      : [undefined];
    // Point definitions are immutable per catalog, shared across all train sessions.
    return {
      projectId,
      ...structuredClone({ item, template, targets }),
      definitions,
      trains,
      payloads,
    };
  }
  private busy(key: string) {
    const group = this.groups.get(key);
    return (
      !!group &&
      (group.starting ||
        group.keys.some((k) => isCaseActive(this.engine.runs[k])))
    );
  }
  arm(
    projectId: string,
    item: SendCase,
    template: Template,
    connections: Connection[],
    definitions: CaseSignal[],
  ) {
    const key = caseKey(projectId, item.id);
    if (!item.schedule) throw new Error("请先设置并保存定时任务。");
    if (this.busy(key) || this.plans.has(key))
      throw new Error("用例已启动或已预约。");
    const snapshot = this.prepare(
      projectId,
      item,
      template,
      connections,
      definitions,
    );
    const window = {
      ...scheduleWindow(item.schedule, Date.now()),
      connectionIds: caseConnectionIds(snapshot.item),
    };
    this.plans.set(key, { window, snapshot });
    this.logSchedule(
      key,
      "已启用定时，下一次 " + new Date(window.startAt).toLocaleString("zh-CN"),
    );
    this.changed();
  }
  // A native alarm and the UI refresh can arrive at the same instant. Advance
  // the reservation synchronously before starting any asynchronous work.
  tick(now = Date.now()) {
    if (!this.engine.active || !this.engine.ready) return;
    for (const [key, plan] of this.plans) {
      const { window, snapshot } = plan;
      if (window.startAt > now) continue;
      if (snapshot.item.schedule!.repeat === "daily") {
        plan.window = {
          ...scheduleWindow(snapshot.item.schedule!, now),
          connectionIds: window.connectionIds,
        };
      } else this.plans.delete(key);
      if (
        now - window.startAt > 60000 ||
        (window.stopAt !== undefined && now >= window.stopAt)
      ) {
        this.logSchedule(key, "已错过定时窗口，跳过本轮，未补发。");
      } else if (this.busy(key)) {
        this.logSchedule(key, "上一轮仍在执行，跳过本轮。");
      } else {
        this.logSchedule(key, "定时任务已触发。");
        void this.begin(snapshot, window.stopAt).catch((error) => {
          this.logSchedule(key, "定时任务启动失败：" + String(error));
          this.changed();
        });
      }
      this.changed();
    }
  }
  async start(
    projectId: string,
    item: SendCase,
    template: Template,
    connections: Connection[],
    definitions: CaseSignal[],
  ) {
    const key = caseKey(projectId, item.id);
    if (this.busy(key) || this.plans.has(key)) return;
    await this.begin(
      this.prepare(projectId, item, template, connections, definitions),
    );
  }
  private async begin(snapshot: Snapshot, stopAt?: number) {
    const {
      projectId,
      item,
      template,
      targets,
      definitions,
      trains,
      payloads,
    } = snapshot;
    const key = caseKey(projectId, item.id);
    for (const old of this.groups.get(key)?.keys ?? []) this.engine.forget(old);
    const group: Group = {
      item,
      keys: [],
      starting: true,
      stopping: false,
      stoppedTrains: new Set(),
    };
    this.groups.set(key, group);
    const base = Date.now();
    try {
      for (const [index, train] of trains.entries()) {
        const childItem = train ? trainCase(item, train) : item;
        for (const connection of targets) {
          if (group.stopping || !this.engine.active) return;
          if (train && group.stoppedTrains.has(train)) break;
          const basePayload = payloads[connection.id];
          const childPayload = train
            ? {
                ...basePayload,
                packet: {
                  ...basePayload.packet,
                  variables: {
                    ...basePayload.packet.variables,
                    trainNumber: train,
                  },
                },
              }
            : basePayload;
          const child = {
            ...childItem,
            id: JSON.stringify([item.id, connection.id, train]),
          };
          group.keys.push(caseKey(projectId, child.id));
          const starting = this.engine.start(
            projectId,
            child,
            template,
            connection,
            definitions,
            {
              fleetTrain: train,
              notBefore:
                train && item.fleet?.staggerMs
                  ? base + index * item.fleet.staggerMs
                  : undefined,
              stopAt,
            },
            childPayload,
          );
          this.changed();
          await starting;
        }
      }
    } finally {
      group.starting = false;
      this.changed();
    }
  }
  async stopTrain(key: string, train: string) {
    const group = this.groups.get(key);
    if (!group || !group.item.fleet) return;
    group.stoppedTrains.add(train);
    await Promise.all(
      group.keys
        .filter((k) => this.engine.runs[k]?.fleetTrain === train)
        .map((k) => this.engine.stop(k)),
    );
    this.changed();
  }
  async stop(key: string) {
    if (this.plans.delete(key)) {
      this.logSchedule(key, "定时已取消。");
      this.changed();
    }
    const group = this.groups.get(key);
    if (!group || !this.busy(key)) return;
    group.stopping = true;
    this.changed();
    await Promise.all(group.keys.map((k) => this.engine.stop(k)));
    this.changed();
  }
}
