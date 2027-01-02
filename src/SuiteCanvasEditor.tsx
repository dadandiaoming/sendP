import {
  createContext,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { DragEvent as ReactDragEvent, ReactNode } from "react";
import { createPortal } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import {
  EditorRenderer,
  EditorState,
  FreeLayoutEditorProvider,
  WorkflowContentChangeType,
  WorkflowDragService,
  WorkflowLineEntity,
  WorkflowNodeEntity,
  WorkflowNodeRenderer,
} from "@flowgram.ai/free-layout-editor";
import type {
  FreeLayoutPluginContext,
  WorkflowJSON,
  WorkflowNodeProps,
  WorkflowNodeRegistry,
} from "@flowgram.ai/free-layout-editor";
import { createFreeLinesPlugin } from "@flowgram.ai/free-lines-plugin";
import { createBackgroundPlugin } from "@flowgram.ai/background-plugin";
import {
  createDownloadPlugin,
  FlowDownloadFormat,
  FlowDownloadService,
} from "@flowgram.ai/export-plugin";
import {
  AutoLayoutService,
  createFreeAutoLayoutPlugin,
} from "@flowgram.ai/free-auto-layout-plugin";
import { createFreeSnapPlugin } from "@flowgram.ai/free-snap-plugin";
import { createFreeStackPlugin } from "@flowgram.ai/free-stack-plugin";
import {
  createMinimapPlugin,
  MinimapRender,
} from "@flowgram.ai/minimap-plugin";
import {
  createPanelManagerPlugin,
  PanelManager,
  type PanelFactory,
} from "@flowgram.ai/panel-manager-plugin";
import "@flowgram.ai/free-layout-editor/index.css";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  ChevronDown,
  ChevronUp,
  Copy,
  Expand,
  GripVertical,
  ImageDown,
  LayoutGrid,
  Layers,
  Maximize2,
  Map as MapIcon,
  Minimize2,
  Minus,
  PanelLeftClose,
  PanelLeftOpen,
  Play,
  Plus,
  Square,
  Trash2,
  Unlink,
  ZoomIn,
} from "lucide-react";
import { conductorColor, conductorTint } from "./conductor";
import { translate as tr } from "./language";
import type { SendCase } from "./projectModel";
import {
  autoLayoutSuiteGraph,
  compileSuiteGraph,
  groupSuiteStages,
  isCaseUnbounded,
  newSuiteStep,
  pruneSuiteEdges,
  stepStageNumbers,
  SUITE_CANVAS_LAYOUT,
  SUITE_START_NODE_ID,
  suiteEdgeId,
  wouldCreateSuiteCycle,
} from "./testSuite";
import type {
  SuiteCanvasEdge,
  SuiteRunState,
  SuiteStage,
  SuiteStepResult,
  TestSuite,
  TestSuiteStep,
} from "./testSuite";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@/components/ui/select";

type Props = {
  suite: TestSuite;
  cases: SendCase[];
  locked: boolean;
  canStart?: boolean;
  fullscreen: boolean;
  onFullscreenChange: (next: boolean) => void;
  onStartSuite?: () => void;
  onStopSuite?: () => void;
  onAddStep?: () => void;
  currentRun?: SuiteRunState;
  errorBanner?: ReactNode;
  onChangeSuite: (updater: (suite: TestSuite) => TestSuite) => void;
  onError: (message: string) => void;
};

type StartNodeData = {
  repeatCount: number;
  armed: boolean;
  armOutput: () => void;
};

type StepNodeData = {
  step: TestSuiteStep;
  item?: SendCase;
  stepNumber: number;
  stage?: Pick<SuiteStage, "stageNumber" | "parallel">;
  runStatus?: SuiteStepResult;
  unwired: boolean;
  locked: boolean;
  atStepLimit: boolean;
  armed: boolean;
  selected: boolean;
  canConnectFromArmed: boolean;
  armOutput: () => void;
  connectInput: () => void;
  setEnabled: (enabled: boolean) => void;
  duplicate: () => void;
  remove: () => void;
};

type SuiteGraph = ReturnType<typeof autoLayoutSuiteGraph>;
type SuiteDiagramPresentation = {
  start: StartNodeData;
  steps: Map<string, StepNodeData>;
  locked: boolean;
  selectedEdgeId: string | null;
  removeEdge: (id: string) => void;
};

const SuiteDiagramContext = createContext<SuiteDiagramPresentation | null>(
  null,
);

function FlowGramSurface({ children }: { children: ReactNode }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<Root>(null);

  useEffect(() => {
    // FlowGram initializes its dependency container during render. Keep it outside Strict Mode's duplicate initialization.
    const host = hostRef.current;
    if (!host) return;
    const mount = document.createElement("div");
    host.append(mount);
    const root = createRoot(mount);
    rootRef.current = root;
    return () => {
      rootRef.current = null;
      mount.remove();
      queueMicrotask(() => root.unmount());
    };
  }, []);

  useEffect(() => {
    rootRef.current?.render(children);
  }, [children]);

  return <div ref={hostRef} className="suite-flowgram-host" />;
}

const CASE_DND_MIME = "application/x-sendp-suite-case";
const MIN_ZOOM = 0.35;
const MAX_ZOOM = 3.0;
const GRID_SNAP = 8;
const NAVIGATION_PANEL = "suite-canvas-navigation";

const navigationPanel: PanelFactory<Record<string, never>> = {
  key: NAVIGATION_PANEL,
  defaultSize: 168,
  resize: false,
  style: { alignSelf: "flex-end", height: "auto", margin: "0 10px 10px 0" },
  render: () => (
    <aside className="suite-canvas-minimap" aria-label={tr("画布缩略图")}>
      <MinimapRender
        containerStyles={{
          position: "relative",
          inset: "auto",
          pointerEvents: "auto",
        }}
        panelStyles={{
          background: "transparent",
          boxShadow: "none",
          border: 0,
          borderRadius: 0,
          padding: 0,
        }}
        inactiveStyle={{ opacity: 1, scale: 1, translateX: 0, translateY: 0 }}
      />
    </aside>
  ),
};

function snapGrid(value: number): number {
  return Math.round(value / GRID_SNAP) * GRID_SNAP;
}

function caseModeSummary(item: SendCase): string {
  if (isCaseUnbounded(item)) {
    return `${tr("持续")} · ${item.intervalMs} ms`;
  }
  if (item.count === 0 && item.scenario && !item.scenario.repeat) {
    return `${tr("故障场景")} · ${item.intervalMs} ms`;
  }
  return `${item.count} ${tr("次")} · ${item.intervalMs} ms`;
}

function stepRunLabel(status?: string): string {
  switch (status) {
    case "running":
      return tr("执行中");
    case "cooldown":
      return tr("等待间隔");
    case "passed":
      return tr("通过");
    case "failed":
      return tr("失败");
    case "skipped":
      return tr("已跳过");
    case "stopped":
      return tr("已停止");
    default:
      return tr("等待");
  }
}

function stepRunTone(status?: string): string {
  if (status === "running" || status === "passed") return "is-passed";
  if (status === "failed") return "is-failed";
  if (status === "cooldown") return "is-waiting";
  return "";
}

const suiteNodeRegistries: WorkflowNodeRegistry[] = [
  {
    type: "suiteStart",
    getOrigin: () => ({ x: 0, y: 0 }),
    meta: {
      isStart: true,
      deleteDisable: true,
      copyDisable: true,
      defaultPorts: [{ type: "output" }],
    },
  },
  {
    type: "suiteStep",
    getOrigin: () => ({ x: 0, y: 0 }),
    meta: {
      copyDisable: true,
      defaultPorts: [{ type: "input" }, { type: "output" }],
    },
  },
];

function toWorkflowJSON({ steps, edges, startPos }: SuiteGraph): WorkflowJSON {
  return {
    nodes: [
      {
        id: SUITE_START_NODE_ID,
        type: "suiteStart",
        meta: { position: startPos },
      },
      ...steps.map((step) => ({
        id: step.id,
        type: "suiteStep",
        meta: {
          position: {
            x: step.x ?? SUITE_CANVAS_LAYOUT.stageXStart,
            y: step.y ?? SUITE_CANVAS_LAYOUT.rowYStart,
          },
        },
      })),
    ],
    edges: edges.map(({ from, to }) => ({
      sourceNodeID: from,
      targetNodeID: to,
    })),
  };
}

function sameWorkflow(left: WorkflowJSON, right: WorkflowJSON) {
  if (
    left.nodes.length !== right.nodes.length ||
    left.edges.length !== right.edges.length
  )
    return false;
  const positions = new Map(
    left.nodes.map(({ id, meta }) => [id, meta?.position]),
  );
  const links = new Set(
    left.edges.map(({ sourceNodeID, targetNodeID }) =>
      suiteEdgeId(sourceNodeID, targetNodeID),
    ),
  );
  return (
    right.nodes.every(({ id, meta }) => {
      const position = positions.get(id);
      return (
        position &&
        position.x === meta?.position?.x &&
        position.y === meta.position.y
      );
    }) &&
    right.edges.every(({ sourceNodeID, targetNodeID }) =>
      links.has(suiteEdgeId(sourceNodeID, targetNodeID)),
    )
  );
}

function SuiteGraphNode({ node }: WorkflowNodeProps) {
  const presentation = useContext(SuiteDiagramContext);
  const start = node.id === SUITE_START_NODE_ID;
  const step = presentation?.steps.get(node.id);
  const locked = presentation?.locked ?? false;
  const containerRef = useRef<HTMLDivElement>(null);
  const portLabel = (output: boolean) =>
    start
      ? tr("起点输出端口")
      : `${tr(output ? "步骤输出端口" : "步骤输入端口")} ${step?.stepNumber ?? ""}`;
  const onPortActivate = (output: boolean) => {
    if (locked) return;
    if (start) presentation?.start.armOutput();
    else if (output) step?.armOutput();
    else step?.connectInput();
  };

  useLayoutEffect(() => {
    for (const port of containerRef.current?.querySelectorAll<HTMLElement>(
      "[data-port-entity-type]",
    ) ?? []) {
      const output = port.dataset.portEntityType === "output";
      port.setAttribute("role", "button");
      port.setAttribute("aria-label", portLabel(output));
      port.setAttribute("aria-disabled", String(locked));
      port.tabIndex = locked ? -1 : 0;
      port.classList.toggle(
        "is-armed",
        output
          ? start
            ? !!presentation?.start.armed
            : !!step?.armed
          : !!step?.canConnectFromArmed,
      );
    }
  });

  if (!presentation || (!start && !step)) return null;

  const color = step && conductorColor(step.step.caseId);
  return (
    <div
      ref={containerRef}
      className="suite-flow-node"
      data-suite-node={node.id}
      onKeyDown={(event) => {
        const port = (event.target as HTMLElement).closest<HTMLElement>(
          "[data-port-entity-type]",
        );
        if (!port || (event.key !== "Enter" && event.key !== " ")) return;
        event.preventDefault();
        event.stopPropagation();
        onPortActivate(port.dataset.portEntityType === "output");
      }}
    >
      <WorkflowNodeRenderer
        node={node}
        className={`suite-canvas-node ${start ? "suite-start-node" : "suite-step-node"} ${step?.selected ? "is-selected" : ""} ${step && !step.step.enabled ? "is-disabled" : ""} ${step?.runStatus?.status === "running" ? "is-running" : ""}`}
        style={{
          width: start
            ? SUITE_CANVAS_LAYOUT.startWidth
            : SUITE_CANVAS_LAYOUT.stepWidth,
          minHeight: start
            ? SUITE_CANVAS_LAYOUT.startHeight
            : SUITE_CANVAS_LAYOUT.stepHeight,
          background:
            color && step?.selected ? conductorTint(color, 0.08) : undefined,
        }}
        portClassName="suite-port"
        portPrimaryColor="var(--accent)"
        portSecondaryColor="var(--accent)"
        portBackgroundColor="var(--bg)"
        onPortClick={(port) => onPortActivate(port.portType === "output")}
      >
        {start ? (
          <>
            <Play size={13} className="suite-start-icon" />
            <div className="suite-start-copy">
              <strong>{tr("起点")}</strong>
              <small>
                {presentation.start.repeatCount === 0
                  ? tr("持续循环")
                  : `${presentation.start.repeatCount} ${tr("轮")}`}
              </small>
            </div>
          </>
        ) : (
          step && <SuiteStepContent data={step} />
        )}
      </WorkflowNodeRenderer>
    </div>
  );
}

function SuiteStepContent({ data }: { data: StepNodeData }) {
  const {
    step,
    item,
    stage,
    runStatus,
    unwired,
    locked,
    atStepLimit,
    stepNumber,
  } = data;
  const color = conductorColor(step.caseId);
  return (
    <>
      <div className="suite-node-head">
        <div className="suite-node-badges">
          <input
            className="flow-canvas-not-draggable"
            type="checkbox"
            disabled={locked}
            checked={step.enabled}
            aria-label={`${tr("启用步骤")} ${stepNumber}`}
            onChange={(e) => data.setEnabled(e.target.checked)}
          />
          {stage ? (
            <span
              className={`suite-stage-badge ${stage.parallel ? "is-parallel" : ""}`}
            >
              {tr("阶段")} {stage.stageNumber}
              {stage.parallel ? ` · ${tr("并行")}` : ""}
            </span>
          ) : (
            <span className="suite-status-tag">{tr("已跳过")}</span>
          )}
          {unwired && <span className="suite-unwired-tag">{tr("未连线")}</span>}
        </div>
        <div className="suite-node-actions">
          <button
            type="button"
            className="flow-canvas-not-draggable suite-node-icon-btn"
            disabled={locked || atStepLimit}
            title={tr("复制步骤")}
            aria-label={`${tr("复制步骤")} ${stepNumber}`}
            onClick={(e) => {
              e.stopPropagation();
              data.duplicate();
            }}
          >
            <Copy size={12} />
          </button>
          <button
            type="button"
            className="flow-canvas-not-draggable suite-node-icon-btn is-danger"
            disabled={locked}
            title={tr("删除步骤")}
            aria-label={`${tr("删除步骤")} ${stepNumber}`}
            onClick={(e) => {
              e.stopPropagation();
              data.remove();
            }}
          >
            <Trash2 size={12} />
          </button>
        </div>
      </div>

      <div className="suite-node-title">
        <span
          className="suite-conductor-dot"
          style={{ background: color }}
          aria-hidden="true"
        />
        <strong>{item ? item.name : tr("用例不存在")}</strong>
      </div>

      <div className="suite-node-meta">
        <span>{item ? caseModeSummary(item) : "—"}</span>
      </div>

      <div className="suite-node-chips">
        <span className="suite-node-chip">
          {step.durationMs !== undefined
            ? `${tr("限时")} ${step.durationMs}ms`
            : tr("按次数结束")}
        </span>
        {step.delayAfterMs > 0 && (
          <span className="suite-node-chip">
            {tr("等待")} {step.delayAfterMs}ms
          </span>
        )}
        {runStatus && (
          <span className={`suite-status-tag ${stepRunTone(runStatus.status)}`}>
            {stepRunLabel(runStatus.status)}
            {runStatus.tx > 0 ? ` · TX ${runStatus.tx}` : ""}
          </span>
        )}
      </div>
    </>
  );
}

function SuiteWireLabel({ line }: { line: WorkflowLineEntity }) {
  const presentation = useContext(SuiteDiagramContext);
  if (line.isDrawing || !presentation || !line.from || !line.to) return null;
  const id = suiteEdgeId(line.from.id, line.to.id);
  const selected = presentation.selectedEdgeId === id;
  const delayMs = presentation.steps.get(line.from.id)?.step.delayAfterMs ?? 0;
  const center = line.center;
  if (!center) return null;
  const style = { left: center.labelX, top: center.labelY };
  if (selected && !presentation.locked) {
    return (
      <button
        type="button"
        className="suite-wire-delete"
        style={style}
        aria-label={tr("删除连线")}
        onMouseDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation();
          presentation.removeEdge(id);
        }}
      >
        <Trash2 size={12} />
      </button>
    );
  }
  return !selected && delayMs > 0 ? (
    <span className="suite-wire-delay-pill" style={style}>
      +{delayMs}ms
    </span>
  ) : null;
}

export default function SuiteCanvasEditor({
  suite,
  cases,
  locked,
  canStart = false,
  fullscreen,
  onFullscreenChange,
  onStartSuite,
  onStopSuite,
  onAddStep,
  currentRun,
  errorBanner,
  onChangeSuite,
  onError,
}: Props) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const nativeFullscreenCleanup = useRef(Promise.resolve());
  const [flow, setFlow] = useState<FreeLayoutPluginContext | null>(null);
  const syncingDocument = useRef(false);
  const [zoom, setZoom] = useState(1);
  const [paletteCollapsed, setPaletteCollapsed] = useState(false);
  const [inspectorCollapsed, setInspectorCollapsed] = useState(false);
  const [selectedStepId, setSelectedStepId] = useState<string | null>(
    () => suite.steps[0]?.id ?? null,
  );
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [armedFromId, setArmedFromId] = useState<string | null>(null);
  const [dropActive, setDropActive] = useState(false);
  const [navigationOpen, setNavigationOpen] = useState(false);
  const [exportingImage, setExportingImage] = useState(false);
  const [arranging, setArranging] = useState(false);

  const resolved = useMemo(
    () => autoLayoutSuiteGraph(suite, false),
    [suite.steps, suite.edges, suite.startPos],
  );
  const { steps, edges, startPos } = resolved;

  const casesById = useMemo(
    () => new Map(cases.map((c) => [c.id, c])),
    [cases],
  );
  const stageMap = useMemo(() => stepStageNumbers(steps), [steps]);
  const stages = useMemo(() => groupSuiteStages(steps), [steps]);

  const workflow = useMemo(() => toWorkflowJSON(resolved), [resolved]);

  function fitCanvasToViewport() {
    if (flow) void flow.tools.fitView(false);
  }

  useEffect(() => {
    if (selectedStepId && !steps.some((s) => s.id === selectedStepId)) {
      setSelectedStepId(steps[0]?.id ?? null);
    } else if (!selectedStepId && steps.length > 0 && !selectedEdgeId) {
      setSelectedStepId(steps[0].id);
    }
  }, [steps, selectedStepId, selectedEdgeId]);

  useEffect(() => {
    if (selectedEdgeId && !edges.some((e) => e.id === selectedEdgeId)) {
      setSelectedEdgeId(null);
    }
  }, [edges, selectedEdgeId]);

  const fitCurrentView = useEffectEvent(fitCanvasToViewport);

  useEffect(() => {
    if (!flow) return;
    const frame = requestAnimationFrame(() => fitCurrentView());
    return () => cancelAnimationFrame(frame);
  }, [flow, suite.id]);

  useLayoutEffect(() => {
    if (!flow || sameWorkflow(flow.document.toJSON(), workflow)) return;
    syncingDocument.current = true;
    try {
      flow.operation.fromJSON(workflow);
    } finally {
      syncingDocument.current = false;
    }
  }, [flow, workflow]);

  useLayoutEffect(() => {
    flow?.playground.config.updateConfig({ readonly: locked });
    setArmedFromId(null);
  }, [flow, suite.id, locked]);

  useEffect(() => {
    if (!flow || flow.document.disposed) return;
    const manager = flow.get(PanelManager);
    if (navigationOpen) manager.open(NAVIGATION_PANEL, "right");
    else manager.close(NAVIGATION_PANEL);
  }, [flow, navigationOpen]);

  const handleFullscreenEscape = useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    if (
      document.activeElement?.closest("[data-radix-popper-content-wrapper]")
    ) {
      return;
    }
    event.preventDefault();
    if (armedFromId) {
      setArmedFromId(null);
    } else {
      onFullscreenChange(false);
    }
  });

  useEffect(() => {
    if (!fullscreen) return;
    const root = document.getElementById("root");
    const wasInert = root?.inert;
    const prevOverflow = document.body.style.overflow;
    viewportRef.current?.focus({ preventScroll: true });
    if (root) root.inert = true;
    document.body.style.overflow = "hidden";

    const onKeyDown = (event: KeyboardEvent) => handleFullscreenEscape(event);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      if (root) root.inert = wasInert ?? false;
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKeyDown);
      viewportRef.current?.focus({ preventScroll: true });
    };
  }, [fullscreen]);

  useEffect(() => {
    if (!fullscreen) return;

    if (isTauri()) {
      const appWindow = getCurrentWindow();
      let active = true;
      // Finish any pending exit before the next entry reads the window state.
      const entered = nativeFullscreenCleanup.current
        .then(async () => {
          if (!active) return false;
          const alreadyFullscreen = await appWindow.isFullscreen();
          if (!active || alreadyFullscreen) return false;
          await appWindow.setFullscreen(true);
          return true;
        })
        .catch(() => false);

      return () => {
        active = false;
        nativeFullscreenCleanup.current = entered
          .then(async (owned) => {
            if (owned) await appWindow.setFullscreen(false);
          })
          .catch(() => {});
      };
    }

    const page = document.documentElement;
    if (document.fullscreenElement || !page.requestFullscreen) return;

    let owned = false;
    const entered = page
      .requestFullscreen()
      .then(() => {
        owned = true;
      })
      .catch(() => {});
    const onFullscreenExit = () => {
      if (owned && !document.fullscreenElement) onFullscreenChange(false);
    };
    document.addEventListener("fullscreenchange", onFullscreenExit);
    return () => {
      document.removeEventListener("fullscreenchange", onFullscreenExit);
      void entered
        .then(() => {
          if (owned && document.fullscreenElement === page) {
            return document.exitFullscreen();
          }
        })
        .catch(() => {});
    };
  }, [fullscreen, onFullscreenChange]);

  function commitGraph(
    nextStepsInput: readonly TestSuiteStep[],
    nextEdgesInput: readonly SuiteCanvasEdge[],
    nextStart = startPos,
  ) {
    const compiled = compileSuiteGraph(nextStepsInput, nextEdgesInput);
    onChangeSuite((prev) => ({
      ...prev,
      steps: compiled.steps,
      edges: compiled.edges,
      startPos: nextStart,
    }));
  }

  function connectNodes(fromId: string, toId: string) {
    if (locked) return;
    if (fromId === toId || toId === SUITE_START_NODE_ID) return;
    if (edges.some((e) => e.from === fromId && e.to === toId)) {
      setArmedFromId(null);
      return;
    }
    if (wouldCreateSuiteCycle(edges, fromId, toId)) {
      onError(tr("不能创建循环连线，请保持编排流向无环。"));
      setArmedFromId(null);
      return;
    }
    onError("");
    const nextEdge: SuiteCanvasEdge = {
      id: suiteEdgeId(fromId, toId),
      from: fromId,
      to: toId,
    };
    commitGraph(steps, [...edges, nextEdge]);
    setSelectedEdgeId(nextEdge.id);
    setArmedFromId(null);
  }

  function removeEdge(edgeId: string) {
    if (locked) return;
    const nextEdges = edges.filter((e) => e.id !== edgeId);
    commitGraph(steps, nextEdges);
    if (selectedEdgeId === edgeId) setSelectedEdgeId(null);
  }

  function insertCaseNode(
    caseItem: SendCase,
    dropPos?: { x: number; y: number },
    autoLinkTail = false,
  ) {
    if (locked) return;
    if (steps.length >= 200) {
      onError(tr("单个测试套件最多包含 200 个步骤。"));
      return;
    }
    onError("");
    const created = newSuiteStep(caseItem);
    let targetX: number = SUITE_CANVAS_LAYOUT.stageXStart;
    let targetY: number = SUITE_CANVAS_LAYOUT.rowYStart;

    if (dropPos) {
      targetX = snapGrid(
        Math.max(16, dropPos.x - SUITE_CANVAS_LAYOUT.stepWidth / 2),
      );
      targetY = snapGrid(
        Math.max(16, dropPos.y - SUITE_CANVAS_LAYOUT.stepHeight / 2),
      );
    } else if (steps.length > 0) {
      const maxX = Math.max(
        ...steps.map((s) => s.x ?? SUITE_CANVAS_LAYOUT.stageXStart),
      );
      const lastStageSteps = steps.filter(
        (s) => Math.abs((s.x ?? 0) - maxX) < 40,
      );
      const avgY =
        lastStageSteps.reduce((acc, s) => acc + (s.y ?? 100), 0) /
        Math.max(1, lastStageSteps.length);
      targetX = snapGrid(maxX + SUITE_CANVAS_LAYOUT.stageXGap);
      targetY = snapGrid(avgY);
    } else {
      targetY = snapGrid(
        startPos.y +
          SUITE_CANVAS_LAYOUT.startHeight / 2 -
          SUITE_CANVAS_LAYOUT.stepHeight / 2,
      );
    }

    const positionedStep: TestSuiteStep = {
      ...created,
      x: targetX,
      y: targetY,
    };

    const nextEdges = [...edges];
    if (steps.length === 0) {
      nextEdges.push({
        id: suiteEdgeId(SUITE_START_NODE_ID, positionedStep.id),
        from: SUITE_START_NODE_ID,
        to: positionedStep.id,
      });
    } else if (autoLinkTail) {
      const outCounts = new Map<string, number>();
      for (const e of edges) {
        outCounts.set(e.from, (outCounts.get(e.from) ?? 0) + 1);
      }
      const terminals = steps.filter((s) => (outCounts.get(s.id) ?? 0) === 0);
      for (const term of terminals) {
        nextEdges.push({
          id: suiteEdgeId(term.id, positionedStep.id),
          from: term.id,
          to: positionedStep.id,
        });
      }
    }

    commitGraph([...steps, positionedStep], nextEdges);
    setSelectedStepId(positionedStep.id);
    setSelectedEdgeId(null);
  }

  function patchStep(
    stepId: string,
    updater: (step: TestSuiteStep) => TestSuiteStep,
  ) {
    if (locked) return;
    const nextSteps = steps.map((s) => (s.id === stepId ? updater(s) : s));
    commitGraph(nextSteps, edges);
  }

  function duplicateStepNode(step: TestSuiteStep) {
    if (locked) return;
    if (steps.length >= 200) {
      onError(tr("单个测试套件最多包含 200 个步骤。"));
      return;
    }
    const clone: TestSuiteStep = {
      ...structuredClone(step),
      id: crypto.randomUUID(),
      x: snapGrid((step.x ?? SUITE_CANVAS_LAYOUT.stageXStart) + 24),
      y: snapGrid(
        (step.y ?? SUITE_CANVAS_LAYOUT.rowYStart) + SUITE_CANVAS_LAYOUT.rowYGap,
      ),
    };
    const incoming = edges
      .filter((e) => e.to === step.id)
      .map((e) => ({
        id: suiteEdgeId(e.from, clone.id),
        from: e.from,
        to: clone.id,
      }));
    commitGraph([...steps, clone], [...edges, ...incoming]);
    setSelectedStepId(clone.id);
    setSelectedEdgeId(null);
  }

  function removeStepNode(stepId: string) {
    if (locked) return;
    const nextSteps = steps.filter((s) => s.id !== stepId);
    const nextEdges = pruneSuiteEdges(edges, nextSteps) ?? [];
    commitGraph(nextSteps, nextEdges);
    if (selectedStepId === stepId) {
      setSelectedStepId(nextSteps[0]?.id ?? null);
    }
  }

  function disconnectNodeEdges(stepId: string) {
    if (locked) return;
    const nextEdges = edges.filter((e) => e.from !== stepId && e.to !== stepId);
    commitGraph(steps, nextEdges);
  }

  async function handleAutoLayout() {
    if (!flow || locked || arranging) return;
    setArranging(true);
    try {
      await flow
        .get(AutoLayoutService)
        .layout({ enableAnimation: false, disableFitView: true });
      if (flow.document.disposed || connectionRules.current.locked) return;
      saveCanvasPositions(flow);
      await flow.tools.fitView(false);
    } catch (error) {
      onError(`${tr("自动排版失败：")}${String(error)}`);
    } finally {
      setArranging(false);
    }
  }

  async function handleExportImage() {
    if (!flow || exportingImage) return;
    setExportingImage(true);
    try {
      await flow
        .get(FlowDownloadService)
        .download({ format: FlowDownloadFormat.PNG });
    } catch (error) {
      onError(`${tr("导出画布图片失败：")}${String(error)}`);
    } finally {
      setExportingImage(false);
    }
  }

  function zoomToLevel(targetZoom: number) {
    if (!flow) return;
    const config = flow.playground.config;
    const viewport = config.getViewport();
    void config.scrollToView({
      position: {
        x: viewport.x + viewport.width / 2,
        y: viewport.y + viewport.height / 2,
      },
      scrollToCenter: true,
      zoom: Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, targetZoom)),
      easing: false,
    });
  }

  function adjustZoom(delta: number) {
    zoomToLevel(zoom + delta);
  }

  function armOutput(nodeId: string) {
    setArmedFromId((current) => (current === nodeId ? null : nodeId));
    setSelectedEdgeId(null);
  }

  function saveCanvasPositions(
    ctx: FreeLayoutPluginContext,
    movedIds?: ReadonlySet<string>,
  ) {
    if (locked || syncingDocument.current) return;
    const positions = new Map(
      ctx.document
        .toJSON()
        .nodes.filter(({ id }) => !movedIds || movedIds.has(id))
        .map(({ id, meta }) => [id, meta?.position]),
    );
    onChangeSuite((previous) => {
      const steps = previous.steps.map((step) => {
        const position = positions.get(step.id);
        return position && (step.x !== position.x || step.y !== position.y)
          ? { ...step, x: position.x, y: position.y }
          : step;
      });
      const startPos = positions.get(SUITE_START_NODE_ID) ?? previous.startPos;
      if (
        steps.every((step, index) => step === previous.steps[index]) &&
        startPos?.x === previous.startPos?.x &&
        startPos?.y === previous.startPos?.y
      )
        return previous;
      return { ...previous, steps, startPos };
    });
  }

  const saveDraggedPositions = useEffectEvent(saveCanvasPositions);

  const saveCanvasConnections = useEffectEvent(
    (ctx: FreeLayoutPluginContext) => {
      if (locked || syncingDocument.current) return;
      const nextEdges = ctx.document
        .toJSON()
        .edges.map(({ sourceNodeID, targetNodeID }) => ({
          id: suiteEdgeId(sourceNodeID, targetNodeID),
          from: sourceNodeID,
          to: targetNodeID,
        }));
      const previousIds = new Set(edges.map(({ id }) => id));
      const newEdge = nextEdges.find(({ id }) => !previousIds.has(id));
      if (!newEdge && nextEdges.length === edges.length) return;

      commitGraph(steps, nextEdges, startPos);
      if (newEdge) {
        setSelectedEdgeId(newEdge.id);
        setArmedFromId(null);
        onError("");
      }
    },
  );

  const handleFlowSelection = useEffectEvent((ctx: FreeLayoutPluginContext) => {
    if (syncingDocument.current) return;
    const selected = ctx.document.selectServices.selection.at(-1);
    if (
      selected instanceof WorkflowLineEntity &&
      selected.from &&
      selected.to
    ) {
      setArmedFromId(null);
      setSelectedEdgeId(suiteEdgeId(selected.from.id, selected.to.id));
      return;
    }
    setSelectedEdgeId(null);
    if (
      selected instanceof WorkflowNodeEntity &&
      selected.id !== SUITE_START_NODE_ID
    ) {
      if (armedFromId && armedFromId !== selected.id) {
        connectNodes(armedFromId, selected.id);
      } else {
        setSelectedStepId(selected.id);
      }
    }
  });

  useEffect(() => {
    if (!flow) return;
    let active = true;
    let queued = false;
    const zoomListener = flow.playground.onZoom(setZoom);
    setZoom(flow.playground.config.zoom);
    const dragListener = flow.get(WorkflowDragService).onNodesDrag((event) => {
      if (event.type === "onDragEnd")
        saveDraggedPositions(flow, new Set(event.nodes.map(({ id }) => id)));
    });
    const selectionListener = flow.document.selectServices.onSelectionChanged(
      () => handleFlowSelection(flow),
    );
    const contentListener = flow.document.onContentChange(({ type }) => {
      if (
        syncingDocument.current ||
        queued ||
        ![
          WorkflowContentChangeType.ADD_LINE,
          WorkflowContentChangeType.DELETE_LINE,
        ].includes(type)
      )
        return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        if (active) saveCanvasConnections(flow);
      });
    });
    return () => {
      active = false;
      zoomListener.dispose();
      dragListener.dispose();
      selectionListener.dispose();
      contentListener.dispose();
    };
  }, [flow]);

  const connectionRules = useRef({ edges, locked, onError });
  useLayoutEffect(() => {
    connectionRules.current = { edges, locked, onError };
  }, [edges, locked, onError]);

  const exportName = useRef(suite.name);
  useLayoutEffect(() => {
    exportName.current = suite.name;
  }, [suite.name]);

  function handleCanvasDragOver(e: ReactDragEvent<HTMLDivElement>) {
    if (locked) return;
    if (e.dataTransfer.types.includes(CASE_DND_MIME)) {
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
      if (!dropActive) setDropActive(true);
    }
  }

  function handleCanvasDrop(e: ReactDragEvent<HTMLDivElement>) {
    setDropActive(false);
    if (locked) return;
    const caseId = e.dataTransfer.getData(CASE_DND_MIME);
    if (!caseId) return;
    e.preventDefault();
    const item = casesById.get(caseId);
    if (!item) return;
    const world = flow?.playground.config.getPosFromMouseEvent(e.nativeEvent);
    if (world) insertCaseNode(item, world, false);
  }

  const selectedStep = steps.find((s) => s.id === selectedStepId) ?? null;
  const selectedCase = selectedStep
    ? casesById.get(selectedStep.caseId)
    : undefined;
  const selectedStage = selectedStep
    ? stageMap.get(selectedStep.id)
    : undefined;
  const selectedUnbounded = selectedCase
    ? isCaseUnbounded(selectedCase)
    : false;
  const selectedInCount = selectedStep
    ? edges.filter((e) => e.to === selectedStep.id).length
    : 0;
  const selectedOutCount = selectedStep
    ? edges.filter((e) => e.from === selectedStep.id).length
    : 0;

  const wiredSteps = new Set(edges.flatMap(({ from, to }) => [from, to]));
  const startData: StartNodeData = {
    repeatCount: suite.repeatCount,
    armed: armedFromId === SUITE_START_NODE_ID,
    armOutput: () => armOutput(SUITE_START_NODE_ID),
  };
  const stepData = new Map<string, StepNodeData>(
    steps.map((step, index) => [
      step.id,
      {
        step,
        item: casesById.get(step.caseId),
        stepNumber: index + 1,
        stage: stageMap.get(step.id),
        runStatus: currentRun?.stepStatuses[step.id],
        unwired: step.enabled && steps.length > 1 && !wiredSteps.has(step.id),
        locked,
        atStepLimit: steps.length >= 200,
        selected: selectedStepId === step.id,
        armed: armedFromId === step.id,
        canConnectFromArmed: !!armedFromId && armedFromId !== step.id,
        armOutput: () => armOutput(step.id),
        connectInput: () => {
          if (armedFromId) connectNodes(armedFromId, step.id);
        },
        setEnabled: (enabled) =>
          patchStep(step.id, (current) => ({ ...current, enabled })),
        duplicate: () => duplicateStepNode(step),
        remove: () => removeStepNode(step.id),
      },
    ]),
  );

  useEffect(() => {
    if (!flow) return;
    const byId = new Map(steps.map((step) => [step.id, step]));
    for (const line of flow.document.getAllEdges()) {
      if (line.isDrawing || !line.from || !line.to) continue;
      const from = byId.get(line.from.id);
      const to = byId.get(line.to.id);
      const selected = selectedEdgeId === suiteEdgeId(line.from.id, line.to.id);
      const status = from && currentRun?.stepStatuses[from.id]?.status;
      const muted = from?.enabled === false || to?.enabled === false;
      line.updateUIState({
        lockedColor: selected
          ? "var(--accent)"
          : muted
            ? "var(--border)"
            : status === "passed" || status === "running"
              ? "var(--online)"
              : from
                ? conductorColor(from.caseId)
                : "var(--accent)",
        strokeWidth: selected ? 3 : 2,
        className: muted ? "suite-wire-muted" : undefined,
      });
    }
  }, [flow, steps, edges, currentRun, selectedEdgeId]);

  const editorContent = (
    <div className={`suite-canvas-shell ${fullscreen ? "is-fullscreen" : ""}`}>
      {fullscreen && (
        <header>
          <div className="panel-heading suite-fullscreen-topbar">
            <div>
              <Layers size={17} />
              <h2>{suite.name || tr("未命名套件")}</h2>
              <span className="subtle">
                {stages.length} {tr("个执行阶段")} ·{" "}
                {steps.filter((s) => s.enabled).length} / {steps.length}{" "}
                {tr("步已启用")}
              </span>
              {currentRun && (
                <span
                  className={`suite-status-tag ${stepRunTone(currentRun.status)}`}
                >
                  {stepRunLabel(currentRun.status)} · TX {currentRun.tx} / RX{" "}
                  {currentRun.rx}
                </span>
              )}
            </div>
            <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
              {locked
                ? onStopSuite && (
                    <Button
                      type="button"
                      size="sm"
                      variant="destructive"
                      onClick={onStopSuite}
                    >
                      <Square size={13} />
                      {tr("停止套件")}
                    </Button>
                  )
                : onStartSuite && (
                    <Button
                      type="button"
                      size="sm"
                      disabled={!canStart}
                      onClick={onStartSuite}
                    >
                      <Play size={13} />
                      {tr("启动套件")}
                    </Button>
                  )}
              {onAddStep && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={locked || steps.length >= 200}
                  onClick={onAddStep}
                >
                  <Plus size={14} />
                  {tr("添加步骤")}
                </Button>
              )}
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => onFullscreenChange(false)}
              >
                <Minimize2 size={14} />
                {tr("退出全屏")} (Esc)
              </Button>
            </div>
          </div>
          {errorBanner}
        </header>
      )}

      <div
        className={`suite-canvas-workspace ${paletteCollapsed ? "is-palette-collapsed" : ""}`}
      >
        {!paletteCollapsed && (
          <aside
            className="suite-case-palette"
            aria-label={tr("可用发送用例库")}
          >
            <div className="suite-palette-header">
              <strong>{tr("发送用例库")}</strong>
              <span>{tr("拖入画布或点 + 添加")}</span>
            </div>
            <div className="suite-palette-list">
              {cases.map((item) => {
                const color = conductorColor(item.id);
                return (
                  <div
                    key={item.id}
                    draggable={!locked}
                    onDragStart={(e) => {
                      e.dataTransfer.setData(CASE_DND_MIME, item.id);
                      e.dataTransfer.effectAllowed = "copy";
                    }}
                    className={`suite-palette-item ${locked ? "is-locked" : ""}`}
                  >
                    <GripVertical
                      size={13}
                      className="suite-palette-grip"
                      aria-hidden="true"
                    />
                    <span
                      className="suite-conductor-dot"
                      style={{ background: color }}
                      aria-hidden="true"
                    />
                    <div className="suite-palette-meta">
                      <strong>{item.name}</strong>
                      <small>{caseModeSummary(item)}</small>
                    </div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      disabled={locked || steps.length >= 200}
                      title={`${tr("添加步骤")}: ${item.name}`}
                      aria-label={`${tr("添加步骤")}: ${item.name}`}
                      onClick={() => insertCaseNode(item, undefined, true)}
                    >
                      <Plus size={14} />
                    </Button>
                  </div>
                );
              })}
            </div>
          </aside>
        )}

        <div className="suite-canvas-main">
          <div className="suite-canvas-controls">
            <div
              className="suite-canvas-toolbar"
              role="toolbar"
              aria-label={tr("画布视图控制")}
            >
              <Button
                type="button"
                variant="ghost"
                size="sm"
                title={paletteCollapsed ? tr("展开用例库") : tr("收起用例库")}
                aria-label={
                  paletteCollapsed ? tr("展开用例库") : tr("收起用例库")
                }
                onClick={() => setPaletteCollapsed((v) => !v)}
              >
                {paletteCollapsed ? (
                  <PanelLeftOpen size={14} />
                ) : (
                  <PanelLeftClose size={14} />
                )}
                {paletteCollapsed ? tr("展开用例库") : tr("收起用例库")}
              </Button>
              <span className="suite-toolbar-sep" aria-hidden="true" />
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                title={tr("缩小画布")}
                aria-label={tr("缩小画布")}
                onClick={() => adjustZoom(-0.2)}
              >
                <Minus size={14} />
              </Button>
              <button
                type="button"
                className="suite-zoom-readout"
                title={tr("重置缩放 100%")}
                onClick={() => zoomToLevel(1)}
              >
                {Math.round(zoom * 100)}%
              </button>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                title={tr("放大画布（最高 300%）")}
                aria-label={tr("放大画布")}
                onClick={() => adjustZoom(0.2)}
              >
                <ZoomIn size={14} />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                title={tr("放大至 150% 大尺寸绘制")}
                onClick={() => zoomToLevel(1.5)}
              >
                150%
              </Button>
              <span className="suite-toolbar-sep" aria-hidden="true" />
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={fitCanvasToViewport}
              >
                <Maximize2 size={13} />
                {tr("适应画布")}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={!flow || locked || arranging || steps.length === 0}
                onClick={() => void handleAutoLayout()}
              >
                <LayoutGrid size={13} />
                {tr("自动排版")}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                disabled={!flow}
                aria-pressed={navigationOpen}
                aria-label={tr("画布缩略图")}
                title={tr("画布缩略图")}
                onClick={() => setNavigationOpen((open) => !open)}
              >
                <MapIcon size={14} />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                disabled={!flow || exportingImage}
                aria-label={tr("导出画布 PNG")}
                title={tr("导出画布 PNG")}
                onClick={() => void handleExportImage()}
              >
                <ImageDown size={14} />
              </Button>
              {!fullscreen && (
                <>
                  <span className="suite-toolbar-sep" aria-hidden="true" />
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    title={`${tr("全屏画布")} (F)`}
                    onClick={() => onFullscreenChange(true)}
                  >
                    <Expand size={13} />
                    {tr("全屏画布")}
                  </Button>
                </>
              )}
            </div>
            <span
              className={`suite-canvas-hint ${armedFromId ? "is-armed" : ""}`}
            >
              {armedFromId
                ? tr(
                    "已选中输出端口：点击目标节点的左侧输入端口完成连线（Esc 取消）",
                  )
                : tr("滚轮最高放大 300% · 双击空白快速放大 · 拖拽右侧端口连线")}
            </span>
          </div>

          <div
            ref={viewportRef}
            className={`suite-canvas-viewport ${dropActive ? "is-drop-active" : ""}`}
            role="region"
            aria-label={tr("自由节点编排画布")}
            tabIndex={0}
            onDoubleClick={(event) => {
              if (
                !(event.target instanceof Element) ||
                event.target.closest(
                  ".suite-flow-node, .gedit-flow-activity-edge",
                )
              )
                return;
              zoomToLevel(zoom >= 1.85 ? 1 : zoom * 1.35);
            }}
            onClick={(event) => {
              if (
                event.target instanceof Element &&
                event.target.closest(".gedit-flow-background-layer")
              ) {
                setArmedFromId(null);
                setSelectedEdgeId(null);
              }
            }}
            onKeyDown={(e) => {
              const tag = (e.target as HTMLElement).tagName;
              if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
                return;
              }
              if (
                (e.key === "f" || e.key === "F") &&
                !e.metaKey &&
                !e.ctrlKey &&
                !e.altKey
              ) {
                e.preventDefault();
                onFullscreenChange(!fullscreen);
                return;
              }
              if (e.key === "+" || e.key === "=") {
                e.preventDefault();
                adjustZoom(0.2);
                return;
              }
              if (e.key === "-") {
                e.preventDefault();
                adjustZoom(-0.2);
                return;
              }
              if (locked) return;
              if (e.key === "Escape") {
                if (armedFromId) e.stopPropagation();
                setArmedFromId(null);
                setSelectedEdgeId(null);
              } else if (
                (e.key === "Backspace" || e.key === "Delete") &&
                selectedEdgeId
              ) {
                e.preventDefault();
                removeEdge(selectedEdgeId);
              }
            }}
            onDragOver={handleCanvasDragOver}
            onDragLeave={(e) => {
              if (
                !(e.relatedTarget instanceof Node) ||
                !e.currentTarget.contains(e.relatedTarget)
              )
                setDropActive(false);
            }}
            onDrop={handleCanvasDrop}
          >
            {steps.length === 0 && (
              <div className="suite-canvas-empty-overlay">
                <p>
                  {tr(
                    "从左侧「发送用例库」将用例拖入画布任意位置，或点击「+」快速创建首个步骤节点。",
                  )}
                </p>
              </div>
            )}

            <FlowGramSurface key={suite.id}>
              <SuiteDiagramContext.Provider
                value={{
                  start: startData,
                  steps: stepData,
                  locked,
                  selectedEdgeId,
                  removeEdge,
                }}
              >
                <FreeLayoutEditorProvider
                  initialData={workflow}
                  nodeRegistries={suiteNodeRegistries}
                  materials={{ renderDefaultNode: SuiteGraphNode }}
                  nodeEngine={{ enable: false }}
                  history={{ enable: false }}
                  background={false}
                  scroll={{ disableScrollBar: true }}
                  playground={{ autoFocus: false, ineractiveType: "MOUSE" }}
                  twoWayConnection={false}
                  canDeleteNode={() => false}
                  canDeleteLine={() => false}
                  canResetLine={() => false}
                  canAddLine={(_ctx, from, to, _lines, silent) => {
                    const rules = connectionRules.current;
                    if (
                      rules.locked ||
                      from.node.id === to.node.id ||
                      to.node.id === SUITE_START_NODE_ID ||
                      rules.edges.some(
                        (edge) =>
                          edge.from === from.node.id && edge.to === to.node.id,
                      )
                    )
                      return false;
                    if (
                      !wouldCreateSuiteCycle(
                        rules.edges,
                        from.node.id,
                        to.node.id,
                      )
                    )
                      return true;
                    if (silent === false)
                      rules.onError(
                        tr("不能创建循环连线，请保持编排流向无环。"),
                      );
                    return false;
                  }}
                  plugins={() => [
                    createBackgroundPlugin({
                      gridSize: 20,
                      dotSize: 1.25,
                      dotColor: "var(--border)",
                      dotOpacity: 1,
                    }),
                    createFreeLinesPlugin({ renderInsideLine: SuiteWireLabel }),
                    createFreeStackPlugin({
                      sortNodes: (nodes) =>
                        [...nodes].sort(
                          (a, b) =>
                            Number(b.id === SUITE_START_NODE_ID) -
                            Number(a.id === SUITE_START_NODE_ID),
                        ),
                    }),
                    createFreeAutoLayoutPlugin({
                      layoutConfig: {
                        rankdir: "LR",
                        ranksep: 76,
                        nodesep: 52,
                        marginx: 32,
                        marginy: 40,
                      },
                    }),
                    createFreeSnapPlugin({
                      enableEdgeSnapping: true,
                      enableGridSnapping: false,
                      enableMultiSnapping: true,
                      edgeColor: "var(--accent)",
                      alignColor: "var(--accent)",
                    }),
                    createPanelManagerPlugin({
                      factories: [navigationPanel],
                      autoResize: false,
                      getPopupContainer: (ctx) => ctx.playground.node,
                    }),
                    createMinimapPlugin({
                      disableLayer: true,
                      enableDisplayAllNodes: true,
                      canvasStyle: {
                        canvasWidth: 166,
                        canvasHeight: 96,
                        canvasBackground: "transparent",
                        viewportBackground: "rgba(82, 127, 211, 0.14)",
                        viewportBorderColor: "#668ee0",
                        nodeColor: "#8797b4",
                      },
                    }),
                    createDownloadPlugin({
                      watermarkSVG: "",
                      getFilename: (format) => {
                        const name = exportName.current
                          .replace(/[\\/:*?"<>|]+/g, "_")
                          .trim();
                        return `${name || "sendp-suite"}.${format}`;
                      },
                    }),
                  ]}
                  onReady={(ctx) => {
                    ctx.playground.config.updateConfig({
                      minZoom: MIN_ZOOM,
                      maxZoom: MAX_ZOOM,
                      readonly: connectionRules.current.locked,
                    });
                    ctx.playground.editorState.changeState(
                      EditorState.STATE_MOUSE_FRIENDLY_SELECT.id,
                    );
                  }}
                  onAllLayersRendered={setFlow}
                  onDispose={(disposed) =>
                    setFlow((current) =>
                      current === disposed ? null : current,
                    )
                  }
                >
                  <EditorRenderer className="suite-flowgram" />
                </FreeLayoutEditorProvider>
              </SuiteDiagramContext.Provider>
            </FlowGramSurface>
          </div>
        </div>
      </div>

      {selectedStep && (
        <div
          className={`suite-node-inspector ${inspectorCollapsed ? "is-collapsed" : ""}`}
          aria-label={tr("选中步骤参数配置")}
        >
          <div className="suite-inspector-header">
            <div className="suite-inspector-title">
              <span
                className="suite-conductor-dot"
                style={{ background: conductorColor(selectedStep.caseId) }}
                aria-hidden="true"
              />
              <strong>{tr("选中节点配置")}</strong>
              {selectedCase && <span>· {selectedCase.name}</span>}
              {selectedStage ? (
                <span
                  className={`suite-stage-badge ${selectedStage.parallel ? "is-parallel" : ""}`}
                >
                  {tr("阶段")} {selectedStage.stageNumber}
                  {selectedStage.parallel ? ` · ${tr("并行")}` : ""}
                </span>
              ) : (
                <span className="suite-status-tag">{tr("已跳过")}</span>
              )}
              <span className="suite-inspector-stats">
                {tr("入线")} {selectedInCount} · {tr("出线")} {selectedOutCount}
              </span>
            </div>
            <div className="row" style={{ gap: 8 }}>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={
                  locked || (selectedInCount === 0 && selectedOutCount === 0)
                }
                onClick={() => disconnectNodeEdges(selectedStep.id)}
              >
                <Unlink size={13} />
                {tr("断开连线")}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={locked}
                onClick={() => removeStepNode(selectedStep.id)}
              >
                <Trash2 size={13} />
                {tr("删除节点")}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                title={inspectorCollapsed ? tr("展开配置栏") : tr("收起配置栏")}
                aria-label={
                  inspectorCollapsed ? tr("展开配置栏") : tr("收起配置栏")
                }
                onClick={() => setInspectorCollapsed((v) => !v)}
              >
                {inspectorCollapsed ? (
                  <ChevronUp size={14} />
                ) : (
                  <ChevronDown size={14} />
                )}
              </Button>
            </div>
          </div>

          {!inspectorCollapsed && (
            <div className="suite-inspector-grid">
              <label>
                {tr("发送用例")}
                <Select
                  disabled={locked}
                  value={selectedStep.caseId}
                  onValueChange={(nextCaseId) => {
                    if (!nextCaseId) return;
                    const nextCase = casesById.get(nextCaseId);
                    patchStep(selectedStep.id, (st) => ({
                      ...st,
                      caseId: nextCaseId,
                      durationMs:
                        nextCase &&
                        isCaseUnbounded(nextCase) &&
                        st.durationMs === undefined
                          ? 5000
                          : st.durationMs,
                    }));
                  }}
                >
                  <SelectTrigger
                    className="w-full min-w-0"
                    aria-label={tr("节点发送用例")}
                  >
                    <span className="min-w-0 truncate">
                      {selectedCase
                        ? `${selectedCase.name} (${caseModeSummary(selectedCase)})`
                        : tr("用例不存在")}
                    </span>
                  </SelectTrigger>
                  <SelectContent>
                    {cases.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.name} ({caseModeSummary(c)})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </label>

              <label>
                {tr("单步限时 (ms)")}
                <Input
                  type="number"
                  min={100}
                  max={86400000}
                  disabled={locked}
                  aria-label={tr("节点单步限时 (ms)")}
                  value={selectedStep.durationMs ?? ""}
                  placeholder={
                    selectedUnbounded
                      ? tr("必填，如 5000")
                      : tr("按次数自然结束")
                  }
                  onChange={(e) => {
                    const raw = e.target.value.trim();
                    if (!raw) {
                      patchStep(selectedStep.id, (st) => ({
                        ...st,
                        durationMs: undefined,
                      }));
                      return;
                    }
                    const num = Number(raw);
                    if (Number.isFinite(num)) {
                      patchStep(selectedStep.id, (st) => ({
                        ...st,
                        durationMs: Math.max(
                          100,
                          Math.min(86400000, Math.trunc(num)),
                        ),
                      }));
                    }
                  }}
                />
              </label>

              <label>
                {tr("步骤后等待 (ms)")}
                <Input
                  type="number"
                  min={0}
                  max={86400000}
                  disabled={locked}
                  aria-label={tr("节点步骤后等待 (ms)")}
                  value={selectedStep.delayAfterMs}
                  onChange={(e) => {
                    const num = Number(e.target.value);
                    patchStep(selectedStep.id, (st) => ({
                      ...st,
                      delayAfterMs: Number.isFinite(num)
                        ? Math.max(0, Math.min(86400000, Math.trunc(num)))
                        : 0,
                    }));
                  }}
                />
              </label>

              <label>
                {tr("步骤备注")}
                <Input
                  disabled={locked}
                  maxLength={500}
                  aria-label={tr("节点步骤备注")}
                  value={selectedStep.note ?? ""}
                  placeholder={tr("可选备注")}
                  onChange={(e) =>
                    patchStep(selectedStep.id, (st) => ({
                      ...st,
                      note: e.target.value || undefined,
                    }))
                  }
                />
              </label>
            </div>
          )}
        </div>
      )}
    </div>
  );

  if (fullscreen && typeof document !== "undefined") {
    return (
      <>
        <div className="suite-fullscreen-placeholder">
          <span>{tr("当前正在全屏画布中编排步骤")}</span>
        </div>
        {createPortal(
          <div
            className="suite-fullscreen-overlay"
            role="dialog"
            aria-modal="true"
            aria-label={`${suite.name || tr("测试套件")} · ${tr("全屏画布")}`}
          >
            {editorContent}
          </div>,
          document.body,
        )}
      </>
    );
  }

  return editorContent;
}
