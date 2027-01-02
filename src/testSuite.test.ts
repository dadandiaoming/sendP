import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import { initialWorkspace, validateWorkspace } from "./types";
import { caseKey, newCase } from "./projectModel";
import type { Project, SendCase } from "./projectModel";
import { createProjectWorkspace, BLANK_TEMPLATE_ID } from "./projectWorkflow";
import type { CaseRun } from "./caseRunner";
import {
  autoLayoutSuiteGraph,
  compileSuiteGraph,
  deriveEdgesFromSteps,
  groupSuiteStages,
  newSuiteStep,
  newTestSuite,
  pruneSuiteEdges,
  SUITE_START_NODE_ID,
  suiteEdgeId,
  suiteReportWorkbook,
  syncCanvasFromTableSteps,
  TestSuiteRunner,
  validateSuiteRunnable,
  wouldCreateSuiteCycle,
} from "./testSuite";
import type { SuiteCaseBridge, TestSuite } from "./testSuite";

function makeFixture(): {
  project: Project;
  caseA: SendCase;
  caseB: SendCase;
  caseContinuous: SendCase;
  ws: ReturnType<typeof initialWorkspace>;
} {
  const baseWs = initialWorkspace();
  const { workspace: ws, project } = createProjectWorkspace(
    baseWs,
    "套件联调项目",
    BLANK_TEMPLATE_ID,
  );
  const connId = ws.connections[0].id;
  project.connectionIds = [connId];
  const caseA: SendCase = {
    ...newCase(project),
    id: "case-a",
    name: "握手初始化",
    count: 3,
    intervalMs: 10,
  };
  const caseB: SendCase = {
    ...newCase(project),
    id: "case-b",
    name: "故障注入",
    count: 2,
    intervalMs: 10,
  };
  const caseContinuous: SendCase = {
    ...newCase(project),
    id: "case-cont",
    name: "持续心跳",
    count: 0,
    intervalMs: 10,
  };
  project.cases = [caseA, caseB, caseContinuous];
  return { project, caseA, caseB, caseContinuous, ws };
}

function createFakeBridge(
  behavior: Record<
    string,
    { fail?: string; autoFinishMs?: number; txPerTick?: number }
  > = {},
): SuiteCaseBridge {
  const runs = new Map<string, CaseRun>();
  const timers = new Map<string, ReturnType<typeof setInterval>>();

  const makeRun = (projectId: string, item: SendCase): CaseRun =>
    ({
      id: `${projectId}:${item.id}`,
      key: caseKey(projectId, item.id),
      item,
      status: "running",
      tx: 0,
      rx: 0,
      txBytes: 0,
      errors: 0,
      message: "发送中",
      events: [],
      samples: {},
      lastBytes: [],
      signalIndex: new Map(),
    }) as unknown as CaseRun;

  return {
    isReady: () => true,
    getRun: (key) => runs.get(key),
    hasSchedule: () => false,
    async startCase(projectId, item) {
      const key = caseKey(projectId, item.id);
      const cfg = behavior[item.id] ?? {};
      const run = makeRun(projectId, item);
      runs.set(key, run);

      if (cfg.fail) {
        run.status = "failed";
        run.errors = 1;
        run.message = cfg.fail;
        return;
      }

      const txStep = cfg.txPerTick ?? 1;
      if (item.count > 0) {
        const timer = setTimeout(() => {
          if (run.status === "running") {
            run.tx = item.count;
            run.rx = 1;
            run.txBytes = item.count * 64;
            run.status = "completed";
            run.message = "已完成";
          }
          timers.delete(key);
        }, cfg.autoFinishMs ?? 20);
        timers.set(key, timer as unknown as ReturnType<typeof setInterval>);
      } else {
        const timer = setInterval(() => {
          if (run.status === "running") {
            run.tx += txStep;
            run.txBytes += txStep * 64;
          }
        }, 12);
        timers.set(key, timer);
      }
    },
    async stopCase(key) {
      const timer = timers.get(key);
      if (timer) {
        clearInterval(timer);
        clearTimeout(timer);
        timers.delete(key);
      }
      const run = runs.get(key);
      if (run && run.status === "running") {
        run.status = "stopped";
        run.message = "已停止";
      }
    },
  };
}

describe("testSuite orchestration and validation", () => {
  it("groups serial and parallel stages and validates unbounded or duplicate parallel cases", () => {
    const { project, caseA, caseB, caseContinuous, ws } = makeFixture();
    const suite = newTestSuite(project);
    const step1 = { ...newSuiteStep(caseA), delayAfterMs: 25 };
    const step2 = {
      ...newSuiteStep(caseB),
      withPrevious: true,
      delayAfterMs: 40,
    };
    const step3 = newSuiteStep(caseContinuous);
    suite.steps = [step1, step2, step3];

    expect(step3.durationMs).toBe(5000);
    const stages = groupSuiteStages(suite.steps);
    expect(stages).toHaveLength(2);
    expect(stages[0].parallel).toBe(true);
    expect(stages[0].steps).toHaveLength(2);
    expect(stages[0].delayAfterMs).toBe(40);
    expect(stages[1].parallel).toBe(false);

    project.suites = [suite];
    expect(() => validateWorkspace(ws)).not.toThrow();

    const duplicateParallel: TestSuite = {
      ...suite,
      steps: [
        newSuiteStep(caseA),
        { ...newSuiteStep(caseA), withPrevious: true },
      ],
    };
    expect(() => validateSuiteRunnable(duplicateParallel, project)).toThrow(
      /并行包含了重复用例/,
    );

    const missingDuration: TestSuite = {
      ...suite,
      steps: [{ ...newSuiteStep(caseContinuous), durationMs: undefined }],
    };
    expect(() => validateSuiteRunnable(missingDuration, project)).toThrow(
      /持续发送模式/,
    );
  });

  it("executes serial + parallel stages, auto-stops timed continuous steps, and generates an Excel report", async () => {
    const { project, caseA, caseB, caseContinuous, ws } = makeFixture();
    const suite: TestSuite = {
      id: "suite-1",
      name: "整车链路回归",
      description: "先握手，再并行发送心跳与故障注入",
      stopOnFailure: true,
      repeatCount: 2,
      steps: [
        { ...newSuiteStep(caseA), delayAfterMs: 10 },
        { ...newSuiteStep(caseContinuous), durationMs: 45, delayAfterMs: 0 },
        {
          ...newSuiteStep(caseB),
          withPrevious: true,
          delayAfterMs: 10,
        },
      ],
    };

    const bridge = createFakeBridge();
    const runner = new TestSuiteRunner(bridge, () => {}, { pollMs: 10 });
    const template = ws.templates.find((t) => t.id === project.templateId)!;

    await runner.start({
      project,
      suite,
      template,
      connections: ws.connections,
      definitions: [],
    });

    const state = runner.runs[suite.id];
    expect(state.status).toBe("passed");
    expect(state.currentRound).toBe(2);
    expect(state.history).toHaveLength(6);
    expect(state.history.every((r) => r.status === "passed")).toBe(true);
    expect(state.tx).toBeGreaterThanOrEqual(12);
    expect(state.errors).toBe(0);

    const xlsxBytes = await suiteReportWorkbook(suite, state);
    const book = new ExcelJS.Workbook();
    const slice = xlsxBytes.buffer.slice(
      xlsxBytes.byteOffset,
      xlsxBytes.byteOffset + xlsxBytes.byteLength,
    ) as ArrayBuffer;
    await book.xlsx.load(slice);
    expect(book.worksheets.map((w) => w.name)).toEqual([
      "套件执行概览",
      "步骤执行明细",
    ]);
    expect(book.getWorksheet("步骤执行明细")?.rowCount).toBe(7);
  });

  it("aborts remaining stages when stopOnFailure is enabled", async () => {
    const { project, caseA, caseB, caseContinuous, ws } = makeFixture();
    const suite: TestSuite = {
      id: "suite-fail",
      name: "异常熔断回归",
      description: "",
      stopOnFailure: true,
      repeatCount: 1,
      steps: [
        newSuiteStep(caseA),
        newSuiteStep(caseB),
        { ...newSuiteStep(caseContinuous), durationMs: 100 },
      ],
    };

    const bridge = createFakeBridge({
      [caseB.id]: { fail: "目标端口连接被拒绝" },
    });
    const runner = new TestSuiteRunner(bridge, () => {}, { pollMs: 10 });
    const template = ws.templates.find((t) => t.id === project.templateId)!;

    await runner.start({
      project,
      suite,
      template,
      connections: ws.connections,
      definitions: [],
    });

    const state = runner.runs[suite.id];
    expect(state.status).toBe("failed");
    expect(state.history.map((r) => r.status)).toEqual([
      "passed",
      "failed",
      "skipped",
    ]);
    expect(state.history[2].message).toContain("跳过");
  });

  it("compiles freeform DAG wires into serial/parallel stages, prevents cycles, and syncs bidirectionally", () => {
    const { project, caseA, caseB, caseContinuous, ws } = makeFixture();
    const s1 = { ...newSuiteStep(caseA), id: "s1", x: 220, y: 120 };
    const s2 = { ...newSuiteStep(caseB), id: "s2", x: 500, y: 240 };
    const s3 = { ...newSuiteStep(caseContinuous), id: "s3", x: 500, y: 60 };
    const s4 = { ...newSuiteStep(caseA), id: "s4", x: 780, y: 120 };

    // Start -> s1 -> (s2, s3 in parallel) -> s4
    const edges = [
      {
        id: suiteEdgeId(SUITE_START_NODE_ID, "s1"),
        from: SUITE_START_NODE_ID,
        to: "s1",
      },
      { id: suiteEdgeId("s1", "s2"), from: "s1", to: "s2" },
      { id: suiteEdgeId("s1", "s3"), from: "s1", to: "s3" },
      { id: suiteEdgeId("s2", "s4"), from: "s2", to: "s4" },
      { id: suiteEdgeId("s3", "s4"), from: "s3", to: "s4" },
    ];

    // Cycle check: s4 -> s1 or s2 -> s1 must be rejected, s1 -> s4 is acyclic
    expect(wouldCreateSuiteCycle(edges, "s4", "s1")).toBe(true);
    expect(wouldCreateSuiteCycle(edges, "s2", "s1")).toBe(true);
    expect(wouldCreateSuiteCycle(edges, "s1", SUITE_START_NODE_ID)).toBe(true);
    expect(wouldCreateSuiteCycle(edges, "s1", "s4")).toBe(false);

    const compiled = compileSuiteGraph([s1, s2, s3, s4], edges);
    // Within parallel stage 2, s3 (y=60) sorts above s2 (y=240)
    expect(compiled.steps.map((s) => s.id)).toEqual(["s1", "s3", "s2", "s4"]);
    expect(compiled.steps.map((s) => Boolean(s.withPrevious))).toEqual([
      false,
      false,
      true,
      false,
    ]);

    const stages = groupSuiteStages(compiled.steps);
    expect(stages).toHaveLength(3);
    expect(stages[0].steps.map((s) => s.id)).toEqual(["s1"]);
    expect(stages[1].parallel).toBe(true);
    expect(stages[1].steps.map((s) => s.id)).toEqual(["s3", "s2"]);
    expect(stages[2].steps.map((s) => s.id)).toEqual(["s4"]);

    // Disabling the first step of a parallel stage must keep the remaining sibling in Stage 2 (not collapse into Stage 1)
    const disabledFirstSibling = compiled.steps.map((s) =>
      s.id === "s3" ? { ...s, enabled: false } : s,
    );
    const recompiled = compileSuiteGraph(disabledFirstSibling, edges);
    const stagesAfterDisable = groupSuiteStages(recompiled.steps);
    expect(stagesAfterDisable).toHaveLength(3);
    expect(stagesAfterDisable[1].steps.map((s) => s.id)).toEqual(["s2"]);

    // Isolated newly dropped node appends safely after wired stages until wired
    const isolated = { ...newSuiteStep(caseB), id: "s5", x: 300, y: 360 };
    const withIsolated = compileSuiteGraph(
      [...compiled.steps, isolated],
      edges,
    );
    expect(groupSuiteStages(withIsolated.steps)).toHaveLength(4);

    // Table sync and workspace persistence validation
    const synced = syncCanvasFromTableSteps(compiled.steps);
    expect(deriveEdgesFromSteps(synced.steps)).toHaveLength(5);
    const laidOut = autoLayoutSuiteGraph(
      { steps: synced.steps, edges: synced.edges, startPos: synced.startPos },
      false,
    );
    project.suites = [
      {
        ...newTestSuite(project),
        steps: laidOut.steps,
        edges: pruneSuiteEdges(laidOut.edges, laidOut.steps),
        startPos: laidOut.startPos,
      },
    ];
    expect(() => validateWorkspace(ws)).not.toThrow();
  });
});
