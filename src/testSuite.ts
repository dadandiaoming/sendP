import ExcelJS from "exceljs";
import { caseConnectionIds, caseKey } from "./projectModel";
import type { CaseSignal, Project, SendCase } from "./projectModel";
import { isCaseActive } from "./caseRunner";
import type { CaseRun } from "./caseRunner";
import type { Connection, Template } from "./types";

export const SUITE_START_NODE_ID = "__start__";

export type SuiteCanvasPoint = {
  x: number;
  y: number;
};

export type SuiteCanvasEdge = {
  id: string;
  from: string;
  to: string;
};

export type TestSuiteStep = {
  id: string;
  caseId: string;
  enabled: boolean;
  withPrevious?: boolean;
  durationMs?: number;
  delayAfterMs: number;
  note?: string;
  x?: number;
  y?: number;
};

export type TestSuite = {
  id: string;
  name: string;
  description: string;
  stopOnFailure: boolean;
  repeatCount: number;
  steps: TestSuiteStep[];
  edges?: SuiteCanvasEdge[];
  startPos?: SuiteCanvasPoint;
};

export type SuiteStage = {
  stageNumber: number;
  parallel: boolean;
  steps: TestSuiteStep[];
  delayAfterMs: number;
};

export type SuiteStepStatus =
  "pending" | "running" | "passed" | "failed" | "skipped" | "stopped";

export type SuiteStepResult = {
  round: number;
  stageNumber: number;
  parallel: boolean;
  stepId: string;
  caseId: string;
  caseName: string;
  status: SuiteStepStatus;
  startedAt?: number;
  endedAt?: number;
  durationMs: number;
  tx: number;
  rx: number;
  txBytes: number;
  errors: number;
  message: string;
  note?: string;
};

export type SuiteRunStatus =
  "running" | "cooldown" | "passed" | "failed" | "stopped";

export type SuiteRunState = {
  suiteId: string;
  projectId: string;
  suiteName: string;
  status: SuiteRunStatus;
  currentRound: number;
  totalRounds: number;
  currentStage: number;
  totalStages: number;
  startedAt: number;
  endedAt?: number;
  tx: number;
  rx: number;
  txBytes: number;
  errors: number;
  message: string;
  stepStatuses: Record<string, SuiteStepResult>;
  history: SuiteStepResult[];
};

export const isSuiteActive = (run?: Pick<SuiteRunState, "status">) =>
  !!run && (run.status === "running" || run.status === "cooldown");

export function isCaseUnbounded(item: SendCase): boolean {
  const finiteScenario = Boolean(item.scenario && !item.scenario.repeat);
  return item.count === 0 && !finiteScenario;
}

export function newSuiteStep(item: SendCase): TestSuiteStep {
  return {
    id: crypto.randomUUID(),
    caseId: item.id,
    enabled: true,
    withPrevious: false,
    ...(isCaseUnbounded(item) ? { durationMs: 5000 } : {}),
    delayAfterMs: 0,
  };
}

export const SUITE_CANVAS_LAYOUT = {
  startX: 36,
  stageXStart: 224,
  stageXGap: 276,
  rowYStart: 64,
  rowYGap: 148,
  startWidth: 116,
  startHeight: 54,
  stepWidth: 224,
  stepHeight: 118,
} as const;

export function suiteEdgeId(from: string, to: string): string {
  return `${from}->${to}`;
}

export function pruneSuiteEdges(
  edges: readonly SuiteCanvasEdge[] | undefined,
  steps: readonly Pick<TestSuiteStep, "id">[],
): SuiteCanvasEdge[] | undefined {
  if (edges === undefined) return undefined;
  const ids = new Set(steps.map((s) => s.id));
  const seen = new Set<string>();
  const next: SuiteCanvasEdge[] = [];
  for (const edge of edges) {
    if (!ids.has(edge.to)) continue;
    if (edge.from !== SUITE_START_NODE_ID && !ids.has(edge.from)) continue;
    if (edge.from === edge.to) continue;
    const key = suiteEdgeId(edge.from, edge.to);
    if (seen.has(key)) continue;
    seen.add(key);
    next.push({ id: key, from: edge.from, to: edge.to });
  }
  return next;
}

export function deriveEdgesFromSteps(
  steps: readonly TestSuiteStep[],
): SuiteCanvasEdge[] {
  if (!steps.length) return [];
  const bands: TestSuiteStep[][] = [];
  for (const step of steps) {
    const prev = bands.at(-1);
    if (prev && step.withPrevious) {
      prev.push(step);
    } else {
      bands.push([step]);
    }
  }
  const edges: SuiteCanvasEdge[] = [];
  for (const first of bands[0]) {
    edges.push({
      id: suiteEdgeId(SUITE_START_NODE_ID, first.id),
      from: SUITE_START_NODE_ID,
      to: first.id,
    });
  }
  for (let i = 0; i < bands.length - 1; i++) {
    for (const fromStep of bands[i]) {
      for (const toStep of bands[i + 1]) {
        edges.push({
          id: suiteEdgeId(fromStep.id, toStep.id),
          from: fromStep.id,
          to: toStep.id,
        });
      }
    }
  }
  return edges;
}

export function wouldCreateSuiteCycle(
  edges: readonly SuiteCanvasEdge[],
  from: string,
  to: string,
): boolean {
  if (to === SUITE_START_NODE_ID || from === to) return true;
  if (from === SUITE_START_NODE_ID) return false;
  const adj = new Map<string, string[]>();
  for (const e of edges) {
    if (e.from === SUITE_START_NODE_ID) continue;
    const list = adj.get(e.from);
    if (list) list.push(e.to);
    else adj.set(e.from, [e.to]);
  }
  const visited = new Set<string>([to]);
  const queue = [to];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (cur === from) return true;
    for (const nxt of adj.get(cur) ?? []) {
      if (!visited.has(nxt)) {
        visited.add(nxt);
        queue.push(nxt);
      }
    }
  }
  return false;
}

export function compileSuiteGraph(
  steps: readonly TestSuiteStep[],
  rawEdges: readonly SuiteCanvasEdge[],
): {
  steps: TestSuiteStep[];
  edges: SuiteCanvasEdge[];
  ranks: Map<string, number>;
} {
  const cleanEdges: SuiteCanvasEdge[] = [];
  for (const edge of pruneSuiteEdges(rawEdges, steps) ?? []) {
    if (!wouldCreateSuiteCycle(cleanEdges, edge.from, edge.to)) {
      cleanEdges.push(edge);
    }
  }

  if (!steps.length) {
    return { steps: [], edges: [], ranks: new Map() };
  }

  const indexOrder = new Map(steps.map((s, idx) => [s.id, idx]));
  const adj = new Map<string, string[]>();
  const inDeg = new Map<string, number>();
  const outDeg = new Map<string, number>();
  const startLinked = new Set<string>();

  for (const s of steps) {
    adj.set(s.id, []);
    inDeg.set(s.id, 0);
    outDeg.set(s.id, 0);
  }

  for (const e of cleanEdges) {
    if (e.from === SUITE_START_NODE_ID) {
      startLinked.add(e.to);
    } else {
      adj.get(e.from)!.push(e.to);
      inDeg.set(e.to, (inDeg.get(e.to) ?? 0) + 1);
      outDeg.set(e.from, (outDeg.get(e.from) ?? 0) + 1);
    }
  }

  const isIsolated = (id: string) =>
    !startLinked.has(id) &&
    (inDeg.get(id) ?? 0) === 0 &&
    (outDeg.get(id) ?? 0) === 0;

  const hasAnyWired = steps.some((s) => !isIsolated(s.id));
  const ranks = new Map<string, number>();
  const remainingIn = new Map(inDeg);
  const queue: string[] = [];

  for (const s of steps) {
    if (hasAnyWired && isIsolated(s.id)) continue;
    if ((remainingIn.get(s.id) ?? 0) === 0) {
      ranks.set(s.id, 1);
      queue.push(s.id);
    }
  }

  while (queue.length > 0) {
    const u = queue.shift()!;
    const uRank = ranks.get(u) ?? 1;
    for (const v of adj.get(u) ?? []) {
      const nextRank = Math.max(ranks.get(v) ?? 1, uRank + 1);
      ranks.set(v, nextRank);
      const rem = (remainingIn.get(v) ?? 1) - 1;
      remainingIn.set(v, rem);
      if (rem <= 0) queue.push(v);
    }
  }

  let maxWiredRank = 0;
  for (const r of ranks.values()) {
    if (r > maxWiredRank) maxWiredRank = r;
  }

  const isolatedSteps = steps
    .filter((s) => !ranks.has(s.id))
    .sort((a, b) => {
      const ax = a.x ?? Number.MAX_SAFE_INTEGER;
      const bx = b.x ?? Number.MAX_SAFE_INTEGER;
      if (ax !== bx) return ax - bx;
      const ay = a.y ?? 0;
      const by = b.y ?? 0;
      if (ay !== by) return ay - by;
      return (indexOrder.get(a.id) ?? 0) - (indexOrder.get(b.id) ?? 0);
    });

  for (const iso of isolatedSteps) {
    maxWiredRank += 1;
    ranks.set(iso.id, maxWiredRank);
  }

  const byRank = new Map<number, TestSuiteStep[]>();
  for (const s of steps) {
    const r = ranks.get(s.id) ?? 1;
    const group = byRank.get(r);
    if (group) group.push(s);
    else byRank.set(r, [s]);
  }

  const sortedRanks = [...byRank.keys()].sort((a, b) => a - b);
  const compiledSteps: TestSuiteStep[] = [];
  for (const r of sortedRanks) {
    const group = byRank.get(r)!;
    group.sort((a, b) => {
      const ay =
        a.y ??
        SUITE_CANVAS_LAYOUT.rowYStart +
          (indexOrder.get(a.id) ?? 0) * SUITE_CANVAS_LAYOUT.rowYGap;
      const by =
        b.y ??
        SUITE_CANVAS_LAYOUT.rowYStart +
          (indexOrder.get(b.id) ?? 0) * SUITE_CANVAS_LAYOUT.rowYGap;
      if (ay !== by) return ay - by;
      return (indexOrder.get(a.id) ?? 0) - (indexOrder.get(b.id) ?? 0);
    });
    let seenEnabled = false;
    for (const step of group) {
      if (step.enabled) {
        compiledSteps.push({ ...step, withPrevious: seenEnabled });
        seenEnabled = true;
      } else {
        compiledSteps.push({ ...step, withPrevious: seenEnabled });
      }
    }
  }

  return { steps: compiledSteps, edges: cleanEdges, ranks };
}

export function autoLayoutSuiteGraph(
  suite: Pick<TestSuite, "steps" | "edges" | "startPos">,
  forcePositions = false,
): {
  steps: TestSuiteStep[];
  edges: SuiteCanvasEdge[];
  startPos: SuiteCanvasPoint;
} {
  const pruned =
    suite.edges !== undefined
      ? (pruneSuiteEdges(suite.edges, suite.steps) ?? [])
      : undefined;
  const baseEdges =
    pruned !== undefined &&
    !(
      pruned.length === 0 &&
      (suite.edges?.length ?? 0) > 0 &&
      suite.steps.length > 0
    )
      ? pruned
      : deriveEdgesFromSteps(suite.steps);
  const { steps, edges, ranks } = compileSuiteGraph(suite.steps, baseEdges);
  if (!steps.length) {
    return {
      steps: [],
      edges: [],
      startPos:
        !forcePositions && suite.startPos
          ? suite.startPos
          : { x: SUITE_CANVAS_LAYOUT.startX, y: 126 },
    };
  }

  const byRank = new Map<number, TestSuiteStep[]>();
  for (const s of steps) {
    const r = ranks.get(s.id) ?? 1;
    const list = byRank.get(r);
    if (list) list.push(s);
    else byRank.set(r, [s]);
  }
  const orderedRanks = [...byRank.keys()].sort((a, b) => a - b);
  const maxRows = Math.max(1, ...[...byRank.values()].map((g) => g.length));
  const totalHeight =
    (maxRows - 1) * SUITE_CANVAS_LAYOUT.rowYGap +
    SUITE_CANVAS_LAYOUT.stepHeight;
  const spineCenterY = SUITE_CANVAS_LAYOUT.rowYStart + totalHeight / 2;

  const positioned = new Map<string, SuiteCanvasPoint>();
  orderedRanks.forEach((rankKey, colIdx) => {
    const group = byRank.get(rankKey)!;
    const groupHeight =
      (group.length - 1) * SUITE_CANVAS_LAYOUT.rowYGap +
      SUITE_CANVAS_LAYOUT.stepHeight;
    const topY = Math.round(spineCenterY - groupHeight / 2);
    const colX =
      SUITE_CANVAS_LAYOUT.stageXStart + colIdx * SUITE_CANVAS_LAYOUT.stageXGap;
    group.forEach((step, rowIdx) => {
      positioned.set(step.id, {
        x: colX,
        y: topY + rowIdx * SUITE_CANVAS_LAYOUT.rowYGap,
      });
    });
  });

  const laidOutSteps = steps.map((step) => {
    const fallback = positioned.get(step.id)!;
    if (
      !forcePositions &&
      typeof step.x === "number" &&
      Number.isFinite(step.x) &&
      typeof step.y === "number" &&
      Number.isFinite(step.y)
    ) {
      return step;
    }
    return { ...step, x: fallback.x, y: fallback.y };
  });

  const defaultStartPos: SuiteCanvasPoint = {
    x: SUITE_CANVAS_LAYOUT.startX,
    y: Math.round(spineCenterY - SUITE_CANVAS_LAYOUT.startHeight / 2),
  };

  return {
    steps: laidOutSteps,
    edges,
    startPos:
      !forcePositions &&
      suite.startPos &&
      Number.isFinite(suite.startPos.x) &&
      Number.isFinite(suite.startPos.y)
        ? suite.startPos
        : defaultStartPos,
  };
}

export function syncCanvasFromTableSteps(steps: readonly TestSuiteStep[]): {
  steps: TestSuiteStep[];
  edges: SuiteCanvasEdge[];
  startPos: SuiteCanvasPoint;
} {
  const edges = deriveEdgesFromSteps(steps);
  return autoLayoutSuiteGraph({ steps: [...steps], edges }, true);
}

export function newTestSuite(project: Project): TestSuite {
  const firstCase = project.cases[0];
  const initialSteps = firstCase ? [newSuiteStep(firstCase)] : [];
  const laidOut = syncCanvasFromTableSteps(initialSteps);
  return {
    id: crypto.randomUUID(),
    name: `测试套件 ${(project.suites?.length ?? 0) + 1}`,
    description: "",
    stopOnFailure: true,
    repeatCount: 1,
    steps: laidOut.steps,
    startPos: laidOut.startPos,
  };
}

export function groupSuiteStages(
  steps: readonly TestSuiteStep[],
): SuiteStage[] {
  const enabled = steps.filter((s) => s.enabled);
  const stages: SuiteStage[] = [];
  for (const step of enabled) {
    const prev = stages.at(-1);
    if (prev && step.withPrevious) {
      prev.steps.push(step);
      prev.parallel = true;
      prev.delayAfterMs = Math.max(prev.delayAfterMs, step.delayAfterMs);
    } else {
      stages.push({
        stageNumber: stages.length + 1,
        parallel: false,
        steps: [step],
        delayAfterMs: step.delayAfterMs,
      });
    }
  }
  return stages;
}

export function stepStageNumbers(
  steps: readonly TestSuiteStep[],
): Map<string, { stageNumber: number; parallel: boolean }> {
  const map = new Map<string, { stageNumber: number; parallel: boolean }>();
  for (const stage of groupSuiteStages(steps)) {
    for (const step of stage.steps) {
      map.set(step.id, {
        stageNumber: stage.stageNumber,
        parallel: stage.parallel,
      });
    }
  }
  return map;
}

export function validateTestSuites(
  value: unknown,
  validCaseIds: Set<string>,
): asserts value is TestSuite[] {
  if (value === undefined) return;
  if (!Array.isArray(value) || value.length > 100)
    throw new Error("项目测试套件列表无效（最多 100 个）。");
  const isObj = (v: unknown): v is Record<string, unknown> =>
    typeof v === "object" && v !== null && !Array.isArray(v);
  const suiteIds = new Set<string>();
  for (const s of value) {
    if (
      !isObj(s) ||
      typeof s.id !== "string" ||
      !s.id ||
      suiteIds.has(s.id) ||
      typeof s.name !== "string" ||
      s.name.length > 120 ||
      typeof s.description !== "string" ||
      s.description.length > 1000 ||
      typeof s.stopOnFailure !== "boolean" ||
      !Number.isSafeInteger(s.repeatCount) ||
      Number(s.repeatCount) < 0 ||
      Number(s.repeatCount) > 1000 ||
      !Array.isArray(s.steps) ||
      s.steps.length > 200
    ) {
      throw new Error("测试套件配置无效。");
    }
    suiteIds.add(s.id);
    const stepIds = new Set<string>();
    for (const step of s.steps) {
      if (
        !isObj(step) ||
        typeof step.id !== "string" ||
        !step.id ||
        stepIds.has(step.id) ||
        typeof step.caseId !== "string" ||
        !validCaseIds.has(step.caseId) ||
        typeof step.enabled !== "boolean" ||
        (step.withPrevious !== undefined &&
          typeof step.withPrevious !== "boolean") ||
        !Number.isSafeInteger(step.delayAfterMs) ||
        Number(step.delayAfterMs) < 0 ||
        Number(step.delayAfterMs) > 86400000 ||
        (step.durationMs !== undefined &&
          (!Number.isSafeInteger(step.durationMs) ||
            Number(step.durationMs) < 100 ||
            Number(step.durationMs) > 86400000)) ||
        (step.note !== undefined &&
          (typeof step.note !== "string" || step.note.length > 500)) ||
        (step.x !== undefined &&
          (typeof step.x !== "number" ||
            !Number.isFinite(step.x) ||
            Math.abs(step.x) > 100000)) ||
        (step.y !== undefined &&
          (typeof step.y !== "number" ||
            !Number.isFinite(step.y) ||
            Math.abs(step.y) > 100000))
      ) {
        throw new Error("测试套件步骤配置无效或引用的用例已不存在。");
      }
      stepIds.add(step.id);
    }
    if (s.startPos !== undefined) {
      if (
        !isObj(s.startPos) ||
        typeof s.startPos.x !== "number" ||
        !Number.isFinite(s.startPos.x) ||
        Math.abs(s.startPos.x) > 100000 ||
        typeof s.startPos.y !== "number" ||
        !Number.isFinite(s.startPos.y) ||
        Math.abs(s.startPos.y) > 100000
      ) {
        throw new Error("测试套件画布起点坐标无效。");
      }
    }
    if (s.edges !== undefined) {
      if (!Array.isArray(s.edges) || s.edges.length > 2000) {
        throw new Error("测试套件画布连线配置无效。");
      }
      for (const edge of s.edges) {
        if (
          !isObj(edge) ||
          typeof edge.id !== "string" ||
          !edge.id ||
          edge.id.length > 260 ||
          typeof edge.from !== "string" ||
          !edge.from ||
          edge.from.length > 120 ||
          typeof edge.to !== "string" ||
          !edge.to ||
          edge.to.length > 120
        ) {
          throw new Error("测试套件画布连线引用无效。");
        }
      }
    }
  }
}

export function validateSuiteRunnable(
  suite: TestSuite,
  project: Project,
): SuiteStage[] {
  if (!suite.name.trim()) throw new Error("请填写测试套件名称。");
  const stages = groupSuiteStages(suite.steps);
  if (!stages.length)
    throw new Error("请至少启用一个测试步骤后再启动测试套件。");
  const casesById = new Map(project.cases.map((c) => [c.id, c]));
  for (const stage of stages) {
    const seenCases = new Set<string>();
    for (const step of stage.steps) {
      const item = casesById.get(step.caseId);
      if (!item) throw new Error("步骤关联的发送用例不存在，请检查套件步骤。");
      if (seenCases.has(step.caseId)) {
        throw new Error(
          `第 ${stage.stageNumber} 阶段并行包含了重复用例「${item.name}」，请改为串行或复制独立用例。`,
        );
      }
      seenCases.add(step.caseId);
      if (isCaseUnbounded(item) && !step.durationMs) {
        throw new Error(
          `用例「${item.name}」为持续发送模式，请在步骤中设置单步持续时长（毫秒）。`,
        );
      }
    }
  }
  return stages;
}

export type SuiteCaseBridge = {
  isReady: () => boolean;
  getRun: (key: string) => CaseRun | undefined;
  hasSchedule: (key: string) => boolean;
  startCase: (
    projectId: string,
    item: SendCase,
    template: Template,
    targets: Connection[],
    definitions: CaseSignal[],
  ) => Promise<void>;
  stopCase: (key: string) => Promise<void>;
};

function sleepAbortable(ms: number, signal: AbortSignal): Promise<boolean> {
  if (ms <= 0) return Promise.resolve(!signal.aborted);
  if (signal.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const onAbort = () => {
      globalThis.clearTimeout(timer);
      resolve(false);
    };
    const timer = globalThis.setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve(!signal.aborted);
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export class TestSuiteRunner {
  readonly runs: Record<string, SuiteRunState> = {};
  private controllers = new Map<string, AbortController>();
  private pollMs: number;

  constructor(
    private bridge: SuiteCaseBridge,
    private changed: () => void = () => {},
    options: { pollMs?: number } = {},
  ) {
    this.pollMs = options.pollMs ?? 60;
  }

  private recomputeTotals(state: SuiteRunState) {
    let tx = 0;
    let rx = 0;
    let txBytes = 0;
    let errors = 0;
    for (const row of state.history) {
      tx += row.tx;
      rx += row.rx;
      txBytes += row.txBytes;
      errors += row.errors;
    }
    for (const active of Object.values(state.stepStatuses)) {
      if (active.status === "running") {
        tx += active.tx;
        rx += active.rx;
        txBytes += active.txBytes;
        errors += active.errors;
      }
    }
    state.tx = tx;
    state.rx = rx;
    state.txBytes = txBytes;
    state.errors = errors;
  }

  async start(options: {
    project: Project;
    suite: TestSuite;
    template: Template;
    connections: Connection[];
    definitions: CaseSignal[];
  }): Promise<void> {
    const { project, suite, template, connections, definitions } = options;
    if (!this.bridge.isReady()) {
      throw new Error("请在桌面端等待网络引擎就绪。");
    }
    if (isSuiteActive(this.runs[suite.id])) {
      throw new Error("该测试套件正在执行中。");
    }
    if (
      Object.values(this.runs).some(
        (r) => r.projectId === project.id && isSuiteActive(r),
      )
    ) {
      throw new Error("当前项目已有其他测试套件正在运行，请先等待完成或停止。");
    }
    const stages = validateSuiteRunnable(suite, project);
    const casesById = new Map(project.cases.map((c) => [c.id, c]));
    for (const stage of stages) {
      for (const step of stage.steps) {
        const item = casesById.get(step.caseId)!;
        const key = caseKey(project.id, item.id);
        if (
          isCaseActive(this.bridge.getRun(key)) ||
          this.bridge.hasSchedule(key)
        ) {
          throw new Error(
            `用例「${item.name}」正在运行或已启用定时，请先停止后再启动测试套件。`,
          );
        }
        const ids = caseConnectionIds(item);
        const targets = connections.filter(
          (c) => ids.includes(c.id) && project.connectionIds.includes(c.id),
        );
        if (!ids.length || targets.length !== ids.length) {
          throw new Error(
            `用例「${item.name}」的通信地址不可用，请先检查配置。`,
          );
        }
      }
    }

    const controller = new AbortController();
    this.controllers.set(suite.id, controller);
    const signal = controller.signal;

    const buildPendingStatuses = (round: number) => {
      const map: Record<string, SuiteStepResult> = {};
      for (const stage of stages) {
        for (const step of stage.steps) {
          map[step.id] = {
            round,
            stageNumber: stage.stageNumber,
            parallel: stage.parallel,
            stepId: step.id,
            caseId: step.caseId,
            caseName: casesById.get(step.caseId)?.name ?? step.caseId,
            status: "pending",
            durationMs: 0,
            tx: 0,
            rx: 0,
            txBytes: 0,
            errors: 0,
            message: "等待执行",
            note: step.note,
          };
        }
      }
      return map;
    };

    const state: SuiteRunState = {
      suiteId: suite.id,
      projectId: project.id,
      suiteName: suite.name,
      status: "running",
      currentRound: 1,
      totalRounds: suite.repeatCount,
      currentStage: 1,
      totalStages: stages.length,
      startedAt: Date.now(),
      tx: 0,
      rx: 0,
      txBytes: 0,
      errors: 0,
      message: "测试套件已启动",
      stepStatuses: buildPendingStatuses(1),
      history: [],
    };
    this.runs[suite.id] = state;
    this.changed();

    let round = 0;
    let anyFailed = false;
    try {
      while (!signal.aborted) {
        round++;
        state.currentRound = round;
        state.stepStatuses = buildPendingStatuses(round);
        let abortedOnFailure = false;

        for (const stage of stages) {
          if (signal.aborted) break;
          state.status = "running";
          state.currentStage = stage.stageNumber;
          state.message = `第 ${round}${suite.repeatCount ? ` / ${suite.repeatCount}` : ""} 轮 · 正在执行阶段 ${stage.stageNumber} / ${stages.length}`;
          this.changed();

          const stageResults = await Promise.all(
            stage.steps.map((step) =>
              this.executeStep({
                project,
                step,
                stage,
                round,
                item: casesById.get(step.caseId)!,
                template,
                connections,
                definitions,
                state,
                signal,
              }),
            ),
          );

          for (const res of stageResults) {
            state.stepStatuses[res.stepId] = res;
            state.history.push(res);
          }
          this.recomputeTotals(state);
          this.changed();

          if (signal.aborted) break;

          const failedStep = stageResults.find((r) => r.status === "failed");
          if (failedStep) {
            anyFailed = true;
            if (suite.stopOnFailure) {
              abortedOnFailure = true;
              for (const remStage of stages) {
                if (remStage.stageNumber <= stage.stageNumber) continue;
                for (const remStep of remStage.steps) {
                  const skipped: SuiteStepResult = {
                    ...state.stepStatuses[remStep.id],
                    status: "skipped",
                    message: `因步骤「${failedStep.caseName}」失败而跳过`,
                  };
                  state.stepStatuses[remStep.id] = skipped;
                  state.history.push(skipped);
                }
              }
              state.message = `步骤「${failedStep.caseName}」失败，已按策略终止套件：${failedStep.message}`;
              this.changed();
              break;
            }
          }

          const hasMoreInRound = stage.stageNumber < stages.length;
          const hasNextRound =
            suite.repeatCount === 0 || round < suite.repeatCount;
          if (stage.delayAfterMs > 0 && (hasMoreInRound || hasNextRound)) {
            state.status = "cooldown";
            state.message = `阶段 ${stage.stageNumber} 完成，等待间隔 ${stage.delayAfterMs} ms…`;
            this.changed();
            const ok = await sleepAbortable(stage.delayAfterMs, signal);
            if (!ok) break;
          }
        }

        if (abortedOnFailure || signal.aborted) break;
        if (suite.repeatCount !== 0 && round >= suite.repeatCount) break;
      }
    } finally {
      this.controllers.delete(suite.id);
      state.endedAt = Date.now();
      if (signal.aborted) {
        state.status = "stopped";
        state.message = "已手动停止测试套件。";
        for (const step of Object.values(state.stepStatuses)) {
          if (step.status === "pending" || step.status === "running") {
            step.status = "stopped";
            step.message = "套件已停止";
          }
        }
      } else if (anyFailed) {
        state.status = "failed";
        if (!state.message.includes("失败")) {
          state.message = `执行结束，存在失败步骤（共完成 ${round} 轮）。`;
        }
      } else {
        state.status = "passed";
        state.message = `全部步骤通过（共完成 ${round} 轮）。`;
      }
      this.recomputeTotals(state);
      this.changed();
    }
  }

  private async executeStep(options: {
    project: Project;
    step: TestSuiteStep;
    stage: SuiteStage;
    round: number;
    item: SendCase;
    template: Template;
    connections: Connection[];
    definitions: CaseSignal[];
    state: SuiteRunState;
    signal: AbortSignal;
  }): Promise<SuiteStepResult> {
    const {
      project,
      step,
      stage,
      round,
      item,
      template,
      connections,
      definitions,
      state,
      signal,
    } = options;
    const key = caseKey(project.id, item.id);
    const ids = caseConnectionIds(item);
    const targets = connections.filter(
      (c) => ids.includes(c.id) && project.connectionIds.includes(c.id),
    );
    const startedAt = Date.now();
    const liveEntry: SuiteStepResult = {
      round,
      stageNumber: stage.stageNumber,
      parallel: stage.parallel,
      stepId: step.id,
      caseId: item.id,
      caseName: item.name,
      status: "running",
      startedAt,
      durationMs: 0,
      tx: 0,
      rx: 0,
      txBytes: 0,
      errors: 0,
      message: "正在执行…",
      note: step.note,
    };
    state.stepStatuses[step.id] = liveEntry;
    this.changed();

    try {
      await this.bridge.startCase(
        project.id,
        item,
        template,
        targets,
        definitions,
      );
    } catch (error) {
      const endedAt = Date.now();
      return {
        ...liveEntry,
        status: signal.aborted ? "stopped" : "failed",
        endedAt,
        durationMs: Math.max(0, endedAt - startedAt),
        errors: 1,
        message: String(error),
      };
    }

    let timedOut = false;
    const deadline =
      step.durationMs !== undefined ? startedAt + step.durationMs : undefined;

    while (!signal.aborted) {
      const run = this.bridge.getRun(key);
      if (run) {
        liveEntry.tx = run.tx;
        liveEntry.rx = run.rx;
        liveEntry.txBytes = run.txBytes;
        liveEntry.errors = run.errors;
        liveEntry.durationMs = Math.max(0, Date.now() - startedAt);
        this.recomputeTotals(state);
      }
      if (!run || !isCaseActive(run)) {
        break;
      }
      if (deadline !== undefined && Date.now() >= deadline) {
        timedOut = true;
        await this.bridge.stopCase(key);
        break;
      }
      const waitMs =
        deadline !== undefined
          ? Math.max(10, Math.min(this.pollMs, deadline - Date.now()))
          : this.pollMs;
      const ok = await sleepAbortable(waitMs, signal);
      if (!ok) break;
    }

    if (signal.aborted && isCaseActive(this.bridge.getRun(key))) {
      await this.bridge.stopCase(key);
    }

    const finalRun = this.bridge.getRun(key);
    const endedAt = Date.now();
    const tx = finalRun?.tx ?? liveEntry.tx;
    const rx = finalRun?.rx ?? liveEntry.rx;
    const txBytes = finalRun?.txBytes ?? liveEntry.txBytes;
    const errors = finalRun?.errors ?? liveEntry.errors;

    let status: SuiteStepStatus = "passed";
    let message = finalRun?.message ?? "步骤执行完成";

    if (signal.aborted) {
      status = "stopped";
      message = "已手动停止";
    } else if (!finalRun) {
      status = "failed";
      message = "未获取到用例运行状态";
    } else if (finalRun.status === "failed" || errors > 0) {
      status = "failed";
      message = finalRun.message || "发送过程中出现错误";
    } else if (timedOut) {
      if (tx === 0) {
        status = "failed";
        message = `在设定时长 ${step.durationMs} ms 内未成功发出任何数据（请检查连接就绪状态）`;
      } else {
        status = "passed";
        message = `按设定时长 ${step.durationMs} ms 完成，共发送 ${tx} 次`;
      }
    } else if (finalRun.status === "stopped") {
      status = "stopped";
      message = "用例在套件执行期间被手动停止";
    } else {
      status = "passed";
      message = `发送完成，共写入 ${tx} 次`;
    }

    return {
      ...liveEntry,
      status,
      endedAt,
      durationMs: Math.max(0, endedAt - startedAt),
      tx,
      rx,
      txBytes,
      errors,
      message,
    };
  }

  async stop(suiteId: string): Promise<void> {
    const controller = this.controllers.get(suiteId);
    if (controller) {
      controller.abort();
    }
  }

  async stopProjectSuites(projectId: string): Promise<void> {
    const active = Object.values(this.runs).filter(
      (r) => r.projectId === projectId && isSuiteActive(r),
    );
    await Promise.all(active.map((r) => this.stop(r.suiteId)));
  }

  dispose() {
    for (const controller of this.controllers.values()) {
      controller.abort();
    }
    this.controllers.clear();
  }
}

const statusLabels: Record<string, string> = {
  passed: "通过",
  failed: "失败",
  stopped: "已停止",
  skipped: "已跳过",
  running: "执行中",
  cooldown: "等待间隔",
  pending: "未执行",
};

export async function suiteReportWorkbook(
  suite: TestSuite,
  run: SuiteRunState,
): Promise<Uint8Array> {
  const book = new ExcelJS.Workbook();
  const styleHead = (
    sheet: ExcelJS.Worksheet,
    headers: string[],
    widths: number[],
  ) => {
    sheet.columns = widths.map((width) => ({ width }));
    const row = sheet.addRow(headers);
    row.font = { bold: true, color: { argb: "FFFFFFFF" } };
    row.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FF2B5FD0" },
    };
  };

  const summary = book.addWorksheet("套件执行概览", {
    views: [{ state: "frozen", ySplit: 1 }],
  });
  styleHead(summary, ["项目 / 指标", "结果"], [28, 56]);
  const fmtTime = (ms?: number) =>
    ms ? new Date(ms).toLocaleString("zh-CN", { hour12: false }) : "—";
  const elapsedMs = Math.max(0, (run.endedAt ?? Date.now()) - run.startedAt);
  for (const row of [
    ["测试套件名称", suite.name],
    ["套件说明", suite.description || "—"],
    ["执行结果", statusLabels[run.status] ?? run.status],
    ["执行摘要", run.message],
    [
      "完成轮次",
      `${run.currentRound}${run.totalRounds ? ` / ${run.totalRounds}` : "（持续循环）"}`,
    ],
    ["失败策略", suite.stopOnFailure ? "遇失败立即终止" : "记录失败并继续"],
    ["开始时间", fmtTime(run.startedAt)],
    ["结束时间", fmtTime(run.endedAt)],
    ["总耗时（毫秒）", elapsedMs],
    ["累计发送次数（TX）", run.tx],
    ["累计接收帧数（RX）", run.rx],
    ["累计发送字节", run.txBytes],
    ["累计错误数", run.errors],
  ]) {
    summary.addRow(row);
  }

  const details = book.addWorksheet("步骤执行明细", {
    views: [{ state: "frozen", ySplit: 1 }],
  });
  const headers = [
    "轮次",
    "阶段",
    "编排模式",
    "发送用例",
    "判定结果",
    "开始时间",
    "结束时间",
    "耗时 (ms)",
    "发送次数 (TX)",
    "接收帧数 (RX)",
    "发送字节",
    "错误数",
    "步骤备注",
    "结果说明",
  ];
  styleHead(
    details,
    headers,
    [8, 8, 12, 26, 12, 22, 22, 12, 14, 14, 14, 10, 24, 46],
  );
  const records = run.history.length
    ? run.history
    : Object.values(run.stepStatuses);
  for (const r of records) {
    details.addRow([
      r.round,
      r.stageNumber,
      r.parallel ? "并行" : "串行",
      r.caseName,
      statusLabels[r.status] ?? r.status,
      fmtTime(r.startedAt),
      fmtTime(r.endedAt),
      r.durationMs,
      r.tx,
      r.rx,
      r.txBytes,
      r.errors,
      r.note || "",
      r.message,
    ]);
  }
  if (details.rowCount > 1) {
    details.autoFilter = {
      from: { row: 1, column: 1 },
      to: { row: details.rowCount, column: headers.length },
    };
  }
  return new Uint8Array(await book.xlsx.writeBuffer());
}
