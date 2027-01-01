import { describe, expect, it, vi } from "vitest";
import { renderToString } from "react-dom/server";
import EndpointMonitor, { aggregateEndpointMetrics } from "./EndpointMonitor";
import type { EndpointSourceRow } from "./EndpointMonitor";
import type { CaseRun } from "./caseRunner";
import { initialWorkspace } from "./types";
import { newCase } from "./projectModel";
import { createProjectWorkspace, BLANK_TEMPLATE_ID } from "./projectWorkflow";

function makeStream(
  overrides: Partial<CaseRun> & Pick<CaseRun, "connection" | "item">,
): CaseRun {
  return {
    id: crypto.randomUUID(),
    key: "proj/case",
    template: initialWorkspace().templates[0],
    definitions: [],
    signalIndex: new Map(),
    status: "running",
    startedAt: 10_000,
    tx: 0,
    rx: 0,
    txBytes: 0,
    rxBytes: 0,
    errors: 0,
    reconnects: 0,
    lastBytes: [],
    frameRates: [],
    message: "运行中",
    events: [],
    traffic: [],
    signalHistory: {
      keys: [],
      traces: new Map(),
    } as unknown as CaseRun["signalHistory"],
    ...overrides,
  };
}

describe("EndpointMonitor", () => {
  it("aggregates multi-stream throughput, reconnects, delay detection, and per-endpoint health", () => {
    const base = initialWorkspace();
    const { workspace: ws, project } = createProjectWorkspace(
      base,
      "多端点监控测试",
      BLANK_TEMPLATE_ID,
    );
    const tcpConn = {
      ...ws.connections[0],
      id: "conn-tcp",
      name: "车载网关 TCP",
    };
    const kafkaConn = {
      ...ws.connections[0],
      id: "conn-kafka",
      name: "地面中心 Kafka",
      protocol: "kafka",
      kafkaBrokers: "10.0.0.1:9092",
      kafkaTopic: "tcms-raw",
      kafkaSecurityProtocol: "SASL_PLAINTEXT" as const,
    };
    project.connectionIds = [tcpConn.id, kafkaConn.id];

    const now = 50_000;
    const currentSec = Math.floor(now / 1000); // 50

    const case1 = {
      ...newCase(project),
      id: "case-1",
      name: "常态周期上报",
      connectionId: kafkaConn.id,
      connectionIds: [kafkaConn.id, tcpConn.id],
      intervalMs: 200,
    };

    const kafkaTrain1 = makeStream({
      connection: kafkaConn,
      item: case1,
      fleetTrain: "0801",
      status: "running",
      tx: 40,
      txBytes: 8000,
      lastTxAt: now - 150,
      traffic: [{ second: currentSec - 2, tx: 2000, rx: 0 }],
      frameRates: [{ second: currentSec - 2, tx: 10, rx: 0 }],
    });
    const kafkaTrain2 = makeStream({
      connection: kafkaConn,
      item: case1,
      fleetTrain: "0802",
      status: "running",
      tx: 35,
      txBytes: 7000,
      lastTxAt: now - 100,
      traffic: [{ second: currentSec - 1, tx: 3000, rx: 0 }],
      frameRates: [{ second: currentSec - 1, tx: 15, rx: 0 }],
    });
    const tcpDelayed = makeStream({
      connection: tcpConn,
      item: case1,
      status: "running",
      tx: 5,
      rx: 2,
      txBytes: 500,
      rxBytes: 128,
      reconnects: 2,
      lastTxAt: now - 4000, // > max(1500, 200 * 3) => delayed
      message: "对端窗口阻塞",
    });

    const rows: EndpointSourceRow[] = [
      {
        key: `${project.id}/${case1.id}`,
        item: case1,
        run: {
          ...kafkaTrain1,
          targets: [kafkaTrain1, kafkaTrain2, tcpDelayed],
        },
      },
    ];

    const snapshots = aggregateEndpointMetrics([kafkaConn, tcpConn], rows, now);
    expect(snapshots).toHaveLength(2);

    const [kafkaSnap, tcpSnap] = snapshots;
    expect(kafkaSnap.state).toBe("online");
    expect(kafkaSnap.stateLabel).toBe("在线运行");
    expect(kafkaSnap.protocolTag).toBe("KAFKA · SASL");
    expect(kafkaSnap.activeStreams).toBe(2);
    expect(kafkaSnap.activeCasesCount).toBe(1);
    expect(kafkaSnap.tx).toBe(75);
    expect(kafkaSnap.txBytes).toBe(15000);
    expect(kafkaSnap.txBytesRate).toBe(500); // (2000 + 3000) / 10
    expect(kafkaSnap.txFramesRate).toBe(2.5); // (10 + 15) / 10
    expect(kafkaSnap.abnormal).toBe(false);

    expect(tcpSnap.state).toBe("abnormal");
    expect(tcpSnap.stateLabel).toBe("发送延迟");
    expect(tcpSnap.abnormal).toBe(true);
    expect(tcpSnap.delayedStreams).toBe(1);
    expect(tcpSnap.reconnects).toBe(2);
    expect(tcpSnap.rx).toBe(2);
  });

  it("renders both cards and list views cleanly without NaN", () => {
    const base = initialWorkspace();
    const conn = base.connections[0];
    const cardsHtml = renderToString(
      <EndpointMonitor
        connections={[conn]}
        rows={[]}
        now={20_000}
        onEditConnection={() => {}}
        onObserveCase={() => {}}
      />,
    );
    expect(cardsHtml).toContain("通信地址实时监控");
    expect(cardsHtml).toContain("endpoint-cards-grid");
    expect(cardsHtml).toContain("近 10 秒发送速率");
    expect(cardsHtml).not.toContain("NaN");

    vi.stubGlobal("localStorage", {
      getItem: (k: string) =>
        k === "sendp.endpointMonitor.view.v1" ? "list" : null,
      setItem: () => {},
    });
    try {
      const listHtml = renderToString(
        <EndpointMonitor
          connections={[conn]}
          rows={[]}
          now={20_000}
          onEditConnection={() => {}}
          onObserveCase={() => {}}
        />,
      );
      expect(listHtml).toContain("协议与目标");
      expect(listHtml).toContain("并发流 / 用例");
      expect(listHtml).not.toContain("NaN");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
