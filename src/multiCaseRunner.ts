import { CaseRunner, isCaseActive } from "./caseRunner";
import type { CaseInvoke, CaseRun, CaseStatus } from "./caseRunner";
import { buildCasePayload, caseConnectionIds, caseKey } from "./projectModel";
import type { CaseSignal, SendCase } from "./projectModel";
import type { Connection, NetworkEvent, Template } from "./types";
import type { TrafficHistory } from "./workbenchChartData";

type Group = {
  item: SendCase;
  keys: string[];
  stopping: boolean;
  starting: boolean;
};
export class MultiCaseRunner {
  readonly engine: CaseRunner;
  private groups = new Map<string, Group>();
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
    this.engine.receive(event);
    if (event.kind !== "tx" && event.kind !== "rx") this.changed();
  }
  dispose() {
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
              message: `${targets.length} 个地址 · ${active.length} 个执行中${failed.length ? ` · ${failed.length} 个失败：${failed.map((r) => `${r.connection.name}：${r.message}`).join("；")}` : ` · ${latest.message}`}`,
              events: targets
                .flatMap((r) =>
                  r.events.map((e) => ({
                    ...e,
                    message: `${r.connection.name} · ${e.message}`,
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
  async start(
    projectId: string,
    item: SendCase,
    template: Template,
    connections: Connection[],
    definitions: CaseSignal[],
  ) {
    const key = caseKey(projectId, item.id);
    if (this.groups.get(key)?.starting || isCaseActive(this.runs[key])) return;
    const ids = caseConnectionIds(item);
    if (
      !ids.length ||
      ids.length !== new Set(ids).size ||
      ids.some((id) => !connections.some((c) => c.id === id))
    )
      throw new Error("请选择至少一个有效的项目通信地址。");
    buildCasePayload(template, item, definitions);
    if (
      item.jsonText === undefined &&
      connections.some((c) => ids.includes(c.id) && c.protocol === "websocket")
    )
      throw new Error("WebSocket 用例请选择 JSON 消息模式。");
    const group: Group = {
      item: structuredClone(item),
      keys: [],
      starting: true,
      stopping: false,
    };
    this.groups.set(key, group);
    try {
      for (const id of ids) {
        if (group.stopping) break;
        const child = {
          ...structuredClone(group.item),
          id: `${item.id}@${id}`,
        };
        group.keys.push(caseKey(projectId, child.id));
        const starting = this.engine.start(
          projectId,
          child,
          template,
          connections.find((c) => c.id === id)!,
          definitions,
        );
        this.changed();
        await starting;
      }
    } finally {
      group.starting = false;
      this.changed();
    }
  }
  async stop(key: string) {
    const group = this.groups.get(key);
    if (!group) return;
    group.stopping = true;
    this.changed();
    await Promise.all(group.keys.map((k) => this.engine.stop(k)));
    this.changed();
  }
}
