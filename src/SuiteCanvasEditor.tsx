import { useEffect, useMemo, useRef, useState } from "react";
import type {
  DragEvent as ReactDragEvent,
  PointerEvent as ReactPointerEvent,
} from "react";
import {
  Copy,
  GripVertical,
  LayoutGrid,
  Maximize2,
  Minus,
  Play,
  Plus,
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
  currentRun?: SuiteRunState;
  onChangeSuite: (updater: (suite: TestSuite) => TestSuite) => void;
  onError: (message: string) => void;
};

type DragState =
  | {
      kind: "pan";
      startClientX: number;
      startClientY: number;
      origPanX: number;
      origPanY: number;
    }
  | {
      kind: "node";
      nodeId: string;
      startClientX: number;
      startClientY: number;
      origX: number;
      origY: number;
      liveX: number;
      liveY: number;
      moved: boolean;
    }
  | {
      kind: "wire";
      fromId: string;
      worldX: number;
      worldY: number;
      snapTargetId: string | null;
      invalidTargetId: string | null;
    };

const CASE_DND_MIME = "application/x-sendp-suite-case";
const MIN_ZOOM = 0.45;
const MAX_ZOOM = 1.75;
const GRID_SNAP = 8;

function snapGrid(value: number): number {
  return Math.round(value / GRID_SNAP) * GRID_SNAP;
}

function clampZoom(value: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Number(value.toFixed(3))));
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

function buildWirePath(x1: number, y1: number, x2: number, y2: number): string {
  const dx = x2 - x1;
  const curvature =
    dx >= 40
      ? Math.min(160, Math.max(56, dx * 0.45))
      : Math.max(76, Math.abs(dx) * 0.45 + 64);
  return `M ${x1} ${y1} C ${x1 + curvature} ${y1}, ${x2 - curvature} ${y2}, ${x2} ${y2}`;
}

export default function SuiteCanvasEditor({
  suite,
  cases,
  locked,
  currentRun,
  onChangeSuite,
  onError,
}: Props) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const [pan, setPan] = useState({ x: 20, y: 20 });
  const [zoom, setZoom] = useState(1);
  const [selectedStepId, setSelectedStepId] = useState<string | null>(
    () => suite.steps[0]?.id ?? null,
  );
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [armedFromId, setArmedFromId] = useState<string | null>(null);
  const [dragState, setDragState] = useState<DragState | null>(null);
  const [dropActive, setDropActive] = useState(false);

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

  // Frame the entire pipeline comfortably whenever switching suites
  useEffect(() => {
    const el = viewportRef.current;
    if (!el || steps.length === 0) {
      setZoom(1);
      setPan({ x: 24, y: 24 });
      return;
    }
    const boxes = [
      {
        x: startPos.x,
        y: startPos.y,
        w: SUITE_CANVAS_LAYOUT.startWidth,
        h: SUITE_CANVAS_LAYOUT.startHeight,
      },
      ...steps.map((s) => ({
        x: s.x ?? SUITE_CANVAS_LAYOUT.stageXStart,
        y: s.y ?? SUITE_CANVAS_LAYOUT.rowYStart,
        w: SUITE_CANVAS_LAYOUT.stepWidth,
        h: SUITE_CANVAS_LAYOUT.stepHeight,
      })),
    ];
    const minX = Math.min(...boxes.map((b) => b.x));
    const minY = Math.min(...boxes.map((b) => b.y));
    const maxX = Math.max(...boxes.map((b) => b.x + b.w));
    const maxY = Math.max(...boxes.map((b) => b.y + b.h));
    const contentW = Math.max(240, maxX - minX + 56);
    const contentH = Math.max(180, maxY - minY + 56);
    if (el.clientWidth > 0 && el.clientHeight > 0) {
      const fitZoom = clampZoom(
        Math.min(1, el.clientWidth / contentW, el.clientHeight / contentH),
      );
      setZoom(fitZoom);
      setPan({
        x: Math.round(
          (el.clientWidth - (maxX - minX) * fitZoom) / 2 - minX * fitZoom,
        ),
        y: Math.round(
          (el.clientHeight - (maxY - minY) * fitZoom) / 2 - minY * fitZoom,
        ),
      });
    }
    // Only re-fit automatically when switching between suites
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [suite.id]);

  // Cursor-centered wheel zoom without scrolling the outer document
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const cursorX = e.clientX - rect.left;
      const cursorY = e.clientY - rect.top;
      setZoom((prevZoom) => {
        const factor = Math.exp(-e.deltaY * 0.0014);
        const nextZoom = clampZoom(prevZoom * factor);
        if (nextZoom === prevZoom) return prevZoom;
        setPan((prevPan) => ({
          x: cursorX - ((cursorX - prevPan.x) / prevZoom) * nextZoom,
          y: cursorY - ((cursorY - prevPan.y) / prevZoom) * nextZoom,
        }));
        return nextZoom;
      });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  function clientToWorld(clientX: number, clientY: number) {
    const rect = viewportRef.current?.getBoundingClientRect();
    if (!rect) return { x: 240, y: 120 };
    return {
      x: (clientX - rect.left - pan.x) / zoom,
      y: (clientY - rect.top - pan.y) / zoom,
    };
  }

  function effectiveNodePos(
    nodeId: string,
    fallbackX: number,
    fallbackY: number,
  ) {
    if (dragState?.kind === "node" && dragState.nodeId === nodeId) {
      return { x: dragState.liveX, y: dragState.liveY };
    }
    return { x: fallbackX, y: fallbackY };
  }

  const liveStartPos = effectiveNodePos(
    SUITE_START_NODE_ID,
    startPos.x,
    startPos.y,
  );

  function getOutputAnchor(nodeId: string) {
    if (nodeId === SUITE_START_NODE_ID) {
      return {
        x: liveStartPos.x + SUITE_CANVAS_LAYOUT.startWidth,
        y: liveStartPos.y + SUITE_CANVAS_LAYOUT.startHeight / 2,
      };
    }
    const st = steps.find((s) => s.id === nodeId);
    if (!st) return { x: 0, y: 0 };
    const pos = effectiveNodePos(
      st.id,
      st.x ?? SUITE_CANVAS_LAYOUT.stageXStart,
      st.y ?? SUITE_CANVAS_LAYOUT.rowYStart,
    );
    return {
      x: pos.x + SUITE_CANVAS_LAYOUT.stepWidth,
      y: pos.y + SUITE_CANVAS_LAYOUT.stepHeight / 2,
    };
  }

  function getInputAnchor(stepId: string) {
    const st = steps.find((s) => s.id === stepId);
    if (!st) return { x: 0, y: 0 };
    const pos = effectiveNodePos(
      st.id,
      st.x ?? SUITE_CANVAS_LAYOUT.stageXStart,
      st.y ?? SUITE_CANVAS_LAYOUT.rowYStart,
    );
    return {
      x: pos.x,
      y: pos.y + SUITE_CANVAS_LAYOUT.stepHeight / 2,
    };
  }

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
        liveStartPos.y +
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
      // Connect from terminal nodes (nodes with no outgoing edges) for 1-click serial append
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
    // Copy incoming edges so duplicating a node places it as a parallel sibling in the same stage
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

  function handleAutoLayout() {
    if (locked) return;
    const laidOut = autoLayoutSuiteGraph({ steps, edges, startPos }, true);
    onChangeSuite((prev) => ({
      ...prev,
      steps: laidOut.steps,
      edges: laidOut.edges,
      startPos: laidOut.startPos,
    }));
    setPan({ x: 20, y: 20 });
    setZoom(1);
  }

  function handleFitView() {
    const el = viewportRef.current;
    if (!el) return;
    const boxes = [
      {
        x: liveStartPos.x,
        y: liveStartPos.y,
        w: SUITE_CANVAS_LAYOUT.startWidth,
        h: SUITE_CANVAS_LAYOUT.startHeight,
      },
      ...steps.map((s) => ({
        x: s.x ?? SUITE_CANVAS_LAYOUT.stageXStart,
        y: s.y ?? SUITE_CANVAS_LAYOUT.rowYStart,
        w: SUITE_CANVAS_LAYOUT.stepWidth,
        h: SUITE_CANVAS_LAYOUT.stepHeight,
      })),
    ];
    const minX = Math.min(...boxes.map((b) => b.x));
    const minY = Math.min(...boxes.map((b) => b.y));
    const maxX = Math.max(...boxes.map((b) => b.x + b.w));
    const maxY = Math.max(...boxes.map((b) => b.y + b.h));
    const contentW = Math.max(240, maxX - minX + 72);
    const contentH = Math.max(180, maxY - minY + 72);
    const fitZoom = clampZoom(
      Math.min(1.1, el.clientWidth / contentW, el.clientHeight / contentH),
    );
    const nextPanX = Math.round(
      (el.clientWidth - (maxX - minX) * fitZoom) / 2 - minX * fitZoom,
    );
    const nextPanY = Math.round(
      (el.clientHeight - (maxY - minY) * fitZoom) / 2 - minY * fitZoom,
    );
    setZoom(fitZoom);
    setPan({ x: nextPanX, y: nextPanY });
  }

  function adjustZoom(delta: number) {
    const el = viewportRef.current;
    const cx = el ? el.clientWidth / 2 : 320;
    const cy = el ? el.clientHeight / 2 : 200;
    setZoom((prev) => {
      const next = clampZoom(prev + delta);
      if (next === prev) return prev;
      setPan((p) => ({
        x: cx - ((cx - p.x) / prev) * next,
        y: cy - ((cy - p.y) / prev) * next,
      }));
      return next;
    });
  }

  function startCanvasPan(e: ReactPointerEvent<HTMLDivElement>) {
    if (e.button !== 0 && e.button !== 1) return;
    const target = e.target as HTMLElement;
    if (
      target.closest(
        ".suite-canvas-node, .suite-port, .suite-wire-group, .suite-canvas-controls",
      )
    ) {
      return;
    }
    setArmedFromId(null);
    setSelectedEdgeId(null);
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragState({
      kind: "pan",
      startClientX: e.clientX,
      startClientY: e.clientY,
      origPanX: pan.x,
      origPanY: pan.y,
    });
  }

  function startNodeDrag(
    e: ReactPointerEvent<HTMLElement>,
    nodeId: string,
    origX: number,
    origY: number,
  ) {
    if (locked || e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest("button, input, .suite-port")) return;
    e.stopPropagation();
    viewportRef.current?.setPointerCapture(e.pointerId);
    if (nodeId !== SUITE_START_NODE_ID) {
      setSelectedStepId(nodeId);
      setSelectedEdgeId(null);
    }
    setDragState({
      kind: "node",
      nodeId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      origX,
      origY,
      liveX: origX,
      liveY: origY,
      moved: false,
    });
  }

  function startPortWire(
    e: ReactPointerEvent<HTMLButtonElement>,
    fromId: string,
  ) {
    if (locked || e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    viewportRef.current?.setPointerCapture(e.pointerId);
    const world = clientToWorld(e.clientX, e.clientY);
    setSelectedEdgeId(null);
    setDragState({
      kind: "wire",
      fromId,
      worldX: world.x,
      worldY: world.y,
      snapTargetId: null,
      invalidTargetId: null,
    });
  }

  function handleViewportPointerMove(e: ReactPointerEvent<HTMLDivElement>) {
    if (!dragState) return;
    if (dragState.kind === "pan") {
      setPan({
        x: dragState.origPanX + (e.clientX - dragState.startClientX),
        y: dragState.origPanY + (e.clientY - dragState.startClientY),
      });
      return;
    }
    if (dragState.kind === "node") {
      const dx = (e.clientX - dragState.startClientX) / zoom;
      const dy = (e.clientY - dragState.startClientY) / zoom;
      const moved = dragState.moved || Math.hypot(dx, dy) > 3;
      setDragState({
        ...dragState,
        liveX: moved ? snapGrid(dragState.origX + dx) : dragState.origX,
        liveY: moved ? snapGrid(dragState.origY + dy) : dragState.origY,
        moved,
      });
      return;
    }
    if (dragState.kind === "wire") {
      const world = clientToWorld(e.clientX, e.clientY);
      let snapTargetId: string | null = null;
      let invalidTargetId: string | null = null;
      let bestDist = 42;
      for (const st of steps) {
        if (st.id === dragState.fromId) continue;
        const anchor = getInputAnchor(st.id);
        const dist = Math.hypot(world.x - anchor.x, world.y - anchor.y);
        const insideCard =
          world.x >= (st.x ?? 0) - 14 &&
          world.x <= (st.x ?? 0) + SUITE_CANVAS_LAYOUT.stepWidth * 0.55 &&
          world.y >= (st.y ?? 0) - 8 &&
          world.y <= (st.y ?? 0) + SUITE_CANVAS_LAYOUT.stepHeight + 8;
        if (dist < bestDist || insideCard) {
          if (wouldCreateSuiteCycle(edges, dragState.fromId, st.id)) {
            invalidTargetId = st.id;
          } else {
            bestDist = Math.min(bestDist, dist);
            snapTargetId = st.id;
            invalidTargetId = null;
          }
        }
      }
      setDragState({
        ...dragState,
        worldX: world.x,
        worldY: world.y,
        snapTargetId,
        invalidTargetId,
      });
    }
  }

  function handleViewportPointerUp(e: ReactPointerEvent<HTMLDivElement>) {
    if (!dragState) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (dragState.kind === "node") {
      if (dragState.moved) {
        if (dragState.nodeId === SUITE_START_NODE_ID) {
          commitGraph(steps, edges, {
            x: dragState.liveX,
            y: dragState.liveY,
          });
        } else {
          const nextSteps = steps.map((s) =>
            s.id === dragState.nodeId
              ? { ...s, x: dragState.liveX, y: dragState.liveY }
              : s,
          );
          commitGraph(nextSteps, edges);
        }
      }
      setDragState(null);
      return;
    }
    if (dragState.kind === "wire") {
      const { fromId, snapTargetId, invalidTargetId, worldX, worldY } =
        dragState;
      const startAnchor = getOutputAnchor(fromId);
      const dragDist = Math.hypot(
        worldX - startAnchor.x,
        worldY - startAnchor.y,
      );
      setDragState(null);
      if (snapTargetId) {
        connectNodes(fromId, snapTargetId);
      } else if (invalidTargetId) {
        onError(tr("不能创建循环连线，请保持编排流向无环。"));
      } else if (dragDist < 8) {
        // Short click on output port arms click-to-connect mode
        setArmedFromId((prev) => (prev === fromId ? null : fromId));
      }
      return;
    }
    setDragState(null);
  }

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
    const world = clientToWorld(e.clientX, e.clientY);
    insertCaseNode(item, world, false);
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

  return (
    <div className="suite-canvas-shell">
      <div className="suite-canvas-workspace">
        <aside className="suite-case-palette" aria-label={tr("可用发送用例库")}>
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
                size="icon-sm"
                title={tr("缩小画布")}
                aria-label={tr("缩小画布")}
                onClick={() => adjustZoom(-0.15)}
              >
                <Minus size={14} />
              </Button>
              <button
                type="button"
                className="suite-zoom-readout"
                title={tr("重置缩放 100%")}
                onClick={() => {
                  setZoom(1);
                  setPan({ x: 24, y: 24 });
                }}
              >
                {Math.round(zoom * 100)}%
              </button>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                title={tr("放大画布")}
                aria-label={tr("放大画布")}
                onClick={() => adjustZoom(0.15)}
              >
                <ZoomIn size={14} />
              </Button>
              <span className="suite-toolbar-sep" aria-hidden="true" />
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={handleFitView}
              >
                <Maximize2 size={13} />
                {tr("适应画布")}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={locked || steps.length === 0}
                onClick={handleAutoLayout}
              >
                <LayoutGrid size={13} />
                {tr("自动排版")}
              </Button>
            </div>
            <span className="suite-canvas-hint">
              {armedFromId
                ? tr(
                    "已选中输出端口：点击目标节点的左侧输入端口完成连线（Esc 取消）",
                  )
                : tr(
                    "拖入用例自由摆放 · 拖拽右侧端口连线（同源分叉为并行，首尾相连为串行）",
                  )}
            </span>
          </div>

          <div
            ref={viewportRef}
            className={`suite-canvas-viewport ${dropActive ? "is-drop-active" : ""} ${dragState?.kind === "pan" ? "is-panning" : ""}`}
            role="region"
            aria-label={tr("自由节点编排画布")}
            tabIndex={0}
            onKeyDown={(e) => {
              if (locked) return;
              const tag = (e.target as HTMLElement).tagName;
              if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
                return;
              }
              if (e.key === "Escape") {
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
            onPointerDown={startCanvasPan}
            onPointerMove={handleViewportPointerMove}
            onPointerUp={handleViewportPointerUp}
            onPointerCancel={() => setDragState(null)}
            onDragOver={handleCanvasDragOver}
            onDragLeave={() => setDropActive(false)}
            onDrop={handleCanvasDrop}
            style={{
              backgroundPosition: `${pan.x}px ${pan.y}px`,
              backgroundSize: `${20 * zoom}px ${20 * zoom}px`,
            }}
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

            <div
              className="suite-canvas-stage"
              style={{
                transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
              }}
            >
              <svg className="suite-canvas-wires" aria-hidden="false">
                <defs>
                  <marker
                    id="suite-arrow-default"
                    viewBox="0 0 10 10"
                    refX="8"
                    refY="5"
                    markerWidth="6"
                    markerHeight="6"
                    orient="auto-start-reverse"
                  >
                    <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="var(--muted)" />
                  </marker>
                  <marker
                    id="suite-arrow-active"
                    viewBox="0 0 10 10"
                    refX="8"
                    refY="5"
                    markerWidth="6"
                    markerHeight="6"
                    orient="auto-start-reverse"
                  >
                    <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="var(--accent)" />
                  </marker>
                  <marker
                    id="suite-arrow-passed"
                    viewBox="0 0 10 10"
                    refX="8"
                    refY="5"
                    markerWidth="6"
                    markerHeight="6"
                    orient="auto-start-reverse"
                  >
                    <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="var(--online)" />
                  </marker>
                </defs>

                {edges.map((edge) => {
                  const p1 = getOutputAnchor(edge.from);
                  const p2 = getInputAnchor(edge.to);
                  const d = buildWirePath(p1.x, p1.y, p2.x, p2.y);
                  const midX = (p1.x + p2.x) / 2;
                  const midY = (p1.y + p2.y) / 2;
                  const fromStep =
                    edge.from === SUITE_START_NODE_ID
                      ? undefined
                      : steps.find((s) => s.id === edge.from);
                  const toStep = steps.find((s) => s.id === edge.to);
                  const muted =
                    (fromStep && !fromStep.enabled) ||
                    (toStep && !toStep.enabled);
                  const fromRun = fromStep
                    ? currentRun?.stepStatuses[fromStep.id]
                    : undefined;
                  const isSelected = selectedEdgeId === edge.id;
                  const wireColor = isSelected
                    ? "var(--accent)"
                    : fromRun?.status === "passed" ||
                        fromRun?.status === "running"
                      ? "var(--online)"
                      : fromStep
                        ? conductorColor(fromStep.caseId)
                        : "var(--accent)";
                  const markerEnd = isSelected
                    ? "url(#suite-arrow-active)"
                    : fromRun?.status === "passed" ||
                        fromRun?.status === "running"
                      ? "url(#suite-arrow-passed)"
                      : "url(#suite-arrow-default)";

                  return (
                    <g
                      key={edge.id}
                      className={`suite-wire-group ${isSelected ? "is-selected" : ""} ${muted ? "is-muted" : ""}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedEdgeId(edge.id);
                      }}
                    >
                      <path className="suite-wire-hit" d={d} />
                      <path
                        className="suite-wire-line"
                        d={d}
                        style={{ stroke: muted ? "var(--border)" : wireColor }}
                        markerEnd={markerEnd}
                      />
                      {fromStep && fromStep.delayAfterMs > 0 && !isSelected && (
                        <g transform={`translate(${midX}, ${midY})`}>
                          <rect
                            x="-30"
                            y="-10"
                            width="60"
                            height="20"
                            rx="4"
                            className="suite-wire-delay-pill"
                          />
                          <text
                            textAnchor="middle"
                            dominantBaseline="central"
                            className="suite-wire-delay-text"
                          >
                            +{fromStep.delayAfterMs}ms
                          </text>
                        </g>
                      )}
                      {isSelected && !locked && (
                        <g
                          className="suite-wire-delete"
                          transform={`translate(${midX}, ${midY})`}
                          role="button"
                          aria-label={tr("删除连线")}
                          onClick={(e) => {
                            e.stopPropagation();
                            removeEdge(edge.id);
                          }}
                        >
                          <circle r="11" />
                          <path d="M -3.5 -3.5 L 3.5 3.5 M 3.5 -3.5 L -3.5 3.5" />
                        </g>
                      )}
                    </g>
                  );
                })}

                {dragState?.kind === "wire" &&
                  (() => {
                    const p1 = getOutputAnchor(dragState.fromId);
                    const p2 = dragState.snapTargetId
                      ? getInputAnchor(dragState.snapTargetId)
                      : { x: dragState.worldX, y: dragState.worldY };
                    const d = buildWirePath(p1.x, p1.y, p2.x, p2.y);
                    return (
                      <path
                        className={`suite-wire-preview ${dragState.invalidTargetId ? "is-invalid" : ""}`}
                        d={d}
                        markerEnd="url(#suite-arrow-active)"
                      />
                    );
                  })()}
              </svg>

              {/* Start Anchor Node */}
              <div
                className={`suite-canvas-node suite-start-node ${armedFromId === SUITE_START_NODE_ID ? "is-armed" : ""}`}
                style={{
                  left: liveStartPos.x,
                  top: liveStartPos.y,
                  width: SUITE_CANVAS_LAYOUT.startWidth,
                  height: SUITE_CANVAS_LAYOUT.startHeight,
                }}
                onPointerDown={(e) =>
                  startNodeDrag(
                    e,
                    SUITE_START_NODE_ID,
                    liveStartPos.x,
                    liveStartPos.y,
                  )
                }
              >
                <Play size={13} className="suite-start-icon" />
                <div className="suite-start-copy">
                  <strong>{tr("起点")}</strong>
                  <small>
                    {suite.repeatCount === 0
                      ? tr("持续循环")
                      : `${suite.repeatCount} ${tr("轮")}`}
                  </small>
                </div>
                <button
                  type="button"
                  disabled={locked}
                  className={`suite-port suite-port-out ${armedFromId === SUITE_START_NODE_ID ? "is-armed" : ""}`}
                  title={tr("拖拽至步骤输入端口建立首阶段连线")}
                  aria-label={tr("起点输出端口")}
                  onPointerDown={(e) => startPortWire(e, SUITE_START_NODE_ID)}
                />
              </div>

              {/* Step Nodes */}
              {steps.map((step, idx) => {
                const pos = effectiveNodePos(
                  step.id,
                  step.x ?? SUITE_CANVAS_LAYOUT.stageXStart,
                  step.y ?? SUITE_CANVAS_LAYOUT.rowYStart,
                );
                const item = casesById.get(step.caseId);
                const color = conductorColor(step.caseId);
                const stageInfo = stageMap.get(step.id);
                const runStatus = currentRun?.stepStatuses[step.id];
                const isSelected = selectedStepId === step.id;
                const isSnapTarget =
                  dragState?.kind === "wire" &&
                  dragState.snapTargetId === step.id;
                const isInvalidTarget =
                  dragState?.kind === "wire" &&
                  dragState.invalidTargetId === step.id;
                const hasWire = edges.some(
                  (e) => e.to === step.id || e.from === step.id,
                );

                return (
                  <div
                    key={step.id}
                    className={[
                      "suite-canvas-node suite-step-node",
                      isSelected ? "is-selected" : "",
                      !step.enabled ? "is-disabled" : "",
                      isSnapTarget ? "is-snap-target" : "",
                      isInvalidTarget ? "is-invalid-target" : "",
                      runStatus?.status === "running" ? "is-running" : "",
                    ]
                      .filter(Boolean)
                      .join(" ")}
                    style={{
                      left: pos.x,
                      top: pos.y,
                      width: SUITE_CANVAS_LAYOUT.stepWidth,
                      minHeight: SUITE_CANVAS_LAYOUT.stepHeight,
                      ...(isSelected
                        ? { background: conductorTint(color, 0.08) }
                        : {}),
                    }}
                    onPointerDown={(e) =>
                      startNodeDrag(e, step.id, pos.x, pos.y)
                    }
                    onClick={() => {
                      if (armedFromId && armedFromId !== step.id) {
                        connectNodes(armedFromId, step.id);
                        return;
                      }
                      setSelectedStepId(step.id);
                      setSelectedEdgeId(null);
                    }}
                  >
                    <button
                      type="button"
                      disabled={locked}
                      className={`suite-port suite-port-in ${isSnapTarget ? "is-snap" : ""} ${armedFromId && armedFromId !== step.id ? "is-ready" : ""}`}
                      title={tr("步骤输入端口")}
                      aria-label={`${tr("步骤输入端口")} ${idx + 1}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (armedFromId && armedFromId !== step.id) {
                          connectNodes(armedFromId, step.id);
                        }
                      }}
                    />

                    <div className="suite-node-head">
                      <div className="suite-node-badges">
                        <input
                          type="checkbox"
                          disabled={locked}
                          checked={step.enabled}
                          aria-label={`${tr("启用步骤")} ${idx + 1}`}
                          onChange={(e) =>
                            patchStep(step.id, (st) => ({
                              ...st,
                              enabled: e.target.checked,
                            }))
                          }
                        />
                        {stageInfo ? (
                          <span
                            className={`suite-stage-badge ${stageInfo.parallel ? "is-parallel" : ""}`}
                          >
                            {tr("阶段")} {stageInfo.stageNumber}
                            {stageInfo.parallel ? ` · ${tr("并行")}` : ""}
                          </span>
                        ) : (
                          <span className="suite-status-tag">
                            {tr("已跳过")}
                          </span>
                        )}
                        {!hasWire && steps.length > 1 && step.enabled && (
                          <span className="suite-unwired-tag">
                            {tr("未连线")}
                          </span>
                        )}
                      </div>
                      <div className="suite-node-actions">
                        <button
                          type="button"
                          className="suite-node-icon-btn"
                          disabled={locked || steps.length >= 200}
                          title={tr("复制步骤")}
                          aria-label={`${tr("复制步骤")} ${idx + 1}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            duplicateStepNode(step);
                          }}
                        >
                          <Copy size={12} />
                        </button>
                        <button
                          type="button"
                          className="suite-node-icon-btn is-danger"
                          disabled={locked}
                          title={tr("删除步骤")}
                          aria-label={`${tr("删除步骤")} ${idx + 1}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            removeStepNode(step.id);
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
                        <span
                          className={`suite-status-tag ${stepRunTone(runStatus.status)}`}
                        >
                          {stepRunLabel(runStatus.status)}
                          {runStatus.tx > 0 ? ` · TX ${runStatus.tx}` : ""}
                        </span>
                      )}
                    </div>

                    <button
                      type="button"
                      disabled={locked}
                      className={`suite-port suite-port-out ${armedFromId === step.id ? "is-armed" : ""}`}
                      title={tr("拖拽至下游步骤输入端口建立串行或并行分叉")}
                      aria-label={`${tr("步骤输出端口")} ${idx + 1}`}
                      onPointerDown={(e) => startPortWire(e, step.id)}
                    />
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {selectedStep && (
        <div
          className="suite-node-inspector"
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
            </div>
          </div>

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
                <SelectTrigger aria-label={tr("节点发送用例")}>
                  {selectedCase
                    ? `${selectedCase.name} (${caseModeSummary(selectedCase)})`
                    : tr("用例不存在")}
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
                  selectedUnbounded ? tr("必填，如 5000") : tr("按次数自然结束")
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
        </div>
      )}
    </div>
  );
}
