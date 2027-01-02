import { useEffect, useMemo, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import {
  ArrowDown,
  ArrowUp,
  Copy,
  Expand,
  FileJson,
  FileSpreadsheet,
  GitBranch,
  Layers,
  List,
  ListChecks,
  Play,
  Plus,
  Square,
  Trash2,
} from "lucide-react";
import { translate as tr, locale } from "./language";
import type { Pma8tSignal } from "./pma8tSignals";
import type { PointTable } from "./pointTables";
import { caseSignals } from "./projectModel";
import type { Project, SendCase } from "./projectModel";
import SuiteCanvasEditor from "./SuiteCanvasEditor";
import type { Template, Workspace } from "./types";
import {
  compileSuiteGraph,
  groupSuiteStages,
  isCaseUnbounded,
  isSuiteActive,
  newSuiteStep,
  newTestSuite,
  stepStageNumbers,
  SUITE_START_NODE_ID,
  suiteEdgeId,
  suiteReportWorkbook,
  syncCanvasFromTableSteps,
} from "./testSuite";
import type {
  SuiteRunState,
  SuiteStepResult,
  TestSuite,
  TestSuiteStep,
} from "./testSuite";
import type { useTestSuiteRuntime } from "./useTestSuiteRuntime";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@/components/ui/select";
import "./features.css";

type Props = {
  ws: Workspace;
  setWs: Dispatch<SetStateAction<Workspace>>;
  project: Project;
  template: Template;
  catalogSignals: Pma8tSignal[];
  catalogTable?: PointTable;
  suiteRuntime: ReturnType<typeof useTestSuiteRuntime>;
  onOpenCases: () => void;
};

const formatBytes = (n: number) =>
  n >= 1048576
    ? `${(n / 1048576).toFixed(1)} MiB`
    : n >= 1024
      ? `${(n / 1024).toFixed(1)} KiB`
      : `${n} B`;

const formatStamp = (ms?: number) =>
  ms ? new Date(ms).toLocaleTimeString(locale(), { hour12: false }) : "—";

const formatDuration = (ms: number) =>
  ms >= 60000
    ? `${(ms / 1000).toFixed(1)} s`
    : ms >= 1000
      ? `${(ms / 1000).toFixed(2)} s`
      : `${ms} ms`;

function suiteStatusLabel(status: string): string {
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
      return tr("未执行");
  }
}

function suiteStatusClass(status?: string): string {
  if (status === "running" || status === "passed") return "is-passed";
  if (status === "cooldown") return "is-waiting";
  if (status === "failed") return "is-failed";
  return "";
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

function buildLiveResultRows(run: SuiteRunState): SuiteStepResult[] {
  const pastRounds = run.history.filter((r) => r.round < run.currentRound);
  const currentRoundSteps = Object.values(run.stepStatuses);
  return [...pastRounds, ...currentRoundSteps];
}

export default function TestSuitePanel({
  ws,
  setWs,
  project,
  template,
  catalogSignals,
  catalogTable,
  suiteRuntime,
  onOpenCases,
}: Props) {
  const suites = project.suites ?? [];
  const [selectedId, setSelectedId] = useState<string>(
    () => suites[0]?.id ?? "",
  );
  const [viewMode, setViewMode] = useState<"canvas" | "table">("canvas");
  const [canvasFullscreen, setCanvasFullscreen] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    if (!suites.length) {
      if (selectedId !== "") setSelectedId("");
      return;
    }
    if (!suites.some((s) => s.id === selectedId)) {
      setSelectedId(suites[0].id);
    }
  }, [suites, selectedId]);

  const selectedSuite = suites.find((s) => s.id === selectedId) ?? suites[0];
  const currentRun = selectedSuite
    ? suiteRuntime.runs[selectedSuite.id]
    : undefined;
  const projectSuiteActive = Object.values(suiteRuntime.runs).some(
    (r) => r.projectId === project.id && isSuiteActive(r),
  );
  const suiteLocked = isSuiteActive(currentRun);

  const casesById = useMemo(
    () => new Map(project.cases.map((c) => [c.id, c])),
    [project.cases],
  );
  const definitions = useMemo(
    () => caseSignals(template, catalogSignals, catalogTable),
    [template, catalogSignals, catalogTable],
  );

  function updateProjectSuites(updater: (prev: TestSuite[]) => TestSuite[]) {
    setWs((old) => ({
      ...old,
      projects: old.projects?.map((p) =>
        p.id === project.id ? { ...p, suites: updater(p.suites ?? []) } : p,
      ),
    }));
  }

  function updateSelectedSuite(updater: (suite: TestSuite) => TestSuite) {
    if (!selectedSuite || suiteLocked) return;
    updateProjectSuites((list) =>
      list.map((s) => (s.id === selectedSuite.id ? updater(s) : s)),
    );
  }

  function createSuite() {
    if (suites.length >= 100) {
      setError(tr("每个项目最多保存 100 个测试套件。"));
      return;
    }
    const created = newTestSuite(project);
    updateProjectSuites((list) => [...list, created]);
    setSelectedId(created.id);
    setError("");
  }

  function duplicateSuite(source: TestSuite) {
    if (suites.length >= 100) {
      setError(tr("每个项目最多保存 100 个测试套件。"));
      return;
    }
    const idMap = new Map<string, string>();
    const clonedSteps = source.steps.map((step) => {
      const nextId = crypto.randomUUID();
      idMap.set(step.id, nextId);
      return {
        ...structuredClone(step),
        id: nextId,
      };
    });
    const clonedEdges = source.edges
      ?.map((edge) => {
        const nextFrom =
          edge.from === SUITE_START_NODE_ID
            ? SUITE_START_NODE_ID
            : idMap.get(edge.from);
        const nextTo = idMap.get(edge.to);
        if (!nextFrom || !nextTo) return null;
        return {
          id: suiteEdgeId(nextFrom, nextTo),
          from: nextFrom,
          to: nextTo,
        };
      })
      .filter((e): e is NonNullable<typeof e> => e !== null);
    const copy: TestSuite = {
      ...structuredClone(source),
      id: crypto.randomUUID(),
      name: `${source.name} (${tr("副本")})`.slice(0, 120),
      steps: clonedSteps,
      ...(clonedEdges !== undefined ? { edges: clonedEdges } : {}),
    };
    updateProjectSuites((list) => [...list, copy]);
    setSelectedId(copy.id);
    setError("");
  }

  function deleteSuite(id: string) {
    if (isSuiteActive(suiteRuntime.runs[id])) return;
    updateProjectSuites((list) => list.filter((s) => s.id !== id));
    setError("");
  }

  function addStep() {
    if (!selectedSuite || suiteLocked) return;
    if (!project.cases.length) {
      setError(tr("当前项目尚无发送用例，请先创建发送用例。"));
      return;
    }
    if (selectedSuite.steps.length >= 200) {
      setError(tr("单个测试套件最多包含 200 个步骤。"));
      return;
    }
    const step = newSuiteStep(project.cases[0]);
    updateSelectedSuite((s) => {
      const synced = syncCanvasFromTableSteps([...s.steps, step]);
      return {
        ...s,
        steps: synced.steps,
        edges: synced.edges,
        startPos: s.startPos ?? synced.startPos,
      };
    });
    setError("");
  }

  function patchStep(
    stepId: string,
    updater: (step: TestSuiteStep) => TestSuiteStep,
    resyncTopology = false,
  ) {
    updateSelectedSuite((s) => {
      const mapped = s.steps.map((st) => (st.id === stepId ? updater(st) : st));
      if (resyncTopology) {
        const synced = syncCanvasFromTableSteps(mapped);
        return {
          ...s,
          steps: synced.steps,
          edges: synced.edges,
          startPos: s.startPos ?? synced.startPos,
        };
      }
      if (s.edges !== undefined) {
        const compiled = compileSuiteGraph(mapped, s.edges);
        return { ...s, steps: compiled.steps, edges: compiled.edges };
      }
      return { ...s, steps: mapped };
    });
  }

  function moveStep(index: number, delta: -1 | 1) {
    if (!selectedSuite || suiteLocked) return;
    const nextIndex = index + delta;
    if (nextIndex < 0 || nextIndex >= selectedSuite.steps.length) return;
    updateSelectedSuite((s) => {
      const next = [...s.steps];
      const [item] = next.splice(index, 1);
      next.splice(nextIndex, 0, item);
      const synced = syncCanvasFromTableSteps(next);
      return {
        ...s,
        steps: synced.steps,
        edges: synced.edges,
        startPos: s.startPos ?? synced.startPos,
      };
    });
  }

  function duplicateStep(index: number) {
    if (!selectedSuite || suiteLocked) return;
    if (selectedSuite.steps.length >= 200) {
      setError(tr("单个测试套件最多包含 200 个步骤。"));
      return;
    }
    updateSelectedSuite((s) => {
      const next = [...s.steps];
      const cloned: TestSuiteStep = {
        ...structuredClone(next[index]),
        id: crypto.randomUUID(),
        withPrevious: false,
      };
      next.splice(index + 1, 0, cloned);
      const synced = syncCanvasFromTableSteps(next);
      return {
        ...s,
        steps: synced.steps,
        edges: synced.edges,
        startPos: s.startPos ?? synced.startPos,
      };
    });
  }

  function removeStep(stepId: string) {
    updateSelectedSuite((s) => {
      const next = s.steps.filter((st) => st.id !== stepId);
      const synced = syncCanvasFromTableSteps(next);
      return {
        ...s,
        steps: synced.steps,
        edges: synced.edges,
        startPos: s.startPos ?? synced.startPos,
      };
    });
  }

  async function handleStart() {
    if (!selectedSuite) return;
    setError("");
    setNotice("");
    try {
      await suiteRuntime.start({
        project,
        suite: selectedSuite,
        template,
        connections: ws.connections,
        definitions,
      });
    } catch (e) {
      setError(String(e));
    }
  }

  async function handleExportExcel() {
    if (!selectedSuite || !currentRun) return;
    setExporting(true);
    setError("");
    try {
      const bytes = await suiteReportWorkbook(selectedSuite, currentRun);
      const safeName = (selectedSuite.name || "suite")
        .replace(/[\\/:*?"<>|]+/g, "_")
        .slice(0, 48);
      const defaultName = `SendP-测试套件报告-${safeName}-${new Date()
        .toISOString()
        .slice(0, 10)}.xlsx`;
      if (isTauri()) {
        const saved = await invoke<string | null>("export_xlsx", {
          defaultName,
          bytes: Array.from(bytes),
        });
        if (saved) setNotice(`${tr("已导出套件测试报告：")}${saved}`);
      } else {
        const copy = new Uint8Array(bytes.byteLength);
        copy.set(bytes);
        const blob = new Blob([copy], {
          type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = defaultName;
        a.click();
        URL.revokeObjectURL(url);
        setNotice(`${tr("已下载套件测试报告：")}${defaultName}`);
      }
    } catch (e) {
      setError(`${tr("导出报告失败：")}${String(e)}`);
    } finally {
      setExporting(false);
    }
  }

  async function handleExportJson() {
    if (!selectedSuite || !currentRun) return;
    setError("");
    try {
      const safeName = (selectedSuite.name || "suite")
        .replace(/[\\/:*?"<>|]+/g, "_")
        .slice(0, 48);
      const defaultName = `SendP-测试套件报告-${safeName}-${new Date()
        .toISOString()
        .slice(0, 10)}.json`;
      const payload = JSON.stringify(
        {
          exportedAt: new Date().toISOString(),
          project: { id: project.id, name: project.name },
          suite: selectedSuite,
          run: currentRun,
        },
        null,
        2,
      );
      if (isTauri()) {
        const saved = await invoke<string | null>("export_workspace", {
          defaultName,
          content: payload,
        });
        if (saved) setNotice(`${tr("已导出 JSON 报告：")}${saved}`);
      } else {
        const blob = new Blob([payload], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = defaultName;
        a.click();
        URL.revokeObjectURL(url);
        setNotice(`${tr("已下载 JSON 报告：")}${defaultName}`);
      }
    } catch (e) {
      setError(`${tr("导出报告失败：")}${String(e)}`);
    }
  }

  if (!project.cases.length) {
    return (
      <div className="feature-page test-suite-page">
        <section className="panel feature-section">
          <div className="panel-heading">
            <div>
              <Layers size={17} />
              <h2>{tr("请先创建发送用例")}</h2>
            </div>
          </div>
          <p className="help-text">
            {tr(
              "测试套件用于按串行或并行阶段编排项目内的多个发送用例。当前项目尚无发送用例，请先前往「发送用例」创建后再进行编排。",
            )}
          </p>
          <div className="row">
            <Button type="button" onClick={onOpenCases}>
              <Plus size={14} />
              {tr("前往发送用例")}
            </Button>
          </div>
        </section>
      </div>
    );
  }

  const stageMap = selectedSuite
    ? stepStageNumbers(selectedSuite.steps)
    : new Map<string, { stageNumber: number; parallel: boolean }>();
  const stages = selectedSuite ? groupSuiteStages(selectedSuite.steps) : [];
  const firstEnabledStepId = selectedSuite?.steps.find((s) => s.enabled)?.id;
  const liveRows = currentRun ? buildLiveResultRows(currentRun) : [];
  const errorBanner = error && (
    <div className="console-error" role="alert">
      {error}
      <Button variant="ghost" size="sm" onClick={() => setError("")}>
        {tr("关闭")}
      </Button>
    </div>
  );

  return (
    <div className="feature-page test-suite-page">
      {!canvasFullscreen && errorBanner}
      {notice && (
        <div className="notice" role="status">
          {notice}
          <Button variant="ghost" size="sm" onClick={() => setNotice("")}>
            {tr("关闭")}
          </Button>
        </div>
      )}

      <div className="suite-layout">
        <section className="panel suite-list-panel">
          <div className="panel-heading">
            <div>
              <ListChecks size={17} />
              <h2>{tr("测试套件列表")}</h2>
            </div>
            <Button
              type="button"
              size="sm"
              disabled={suites.length >= 100}
              onClick={createSuite}
            >
              <Plus size={14} />
              {tr("新建套件")}
            </Button>
          </div>

          <div className="suite-list-body">
            {suites.length === 0 ? (
              <p className="help-text">
                {tr("尚无测试套件，点击上方「新建套件」编排多用例回归流程。")}
              </p>
            ) : (
              suites.map((suite) => {
                const run = suiteRuntime.runs[suite.id];
                const enabledSteps = suite.steps.filter((s) => s.enabled);
                const suiteStages = groupSuiteStages(suite.steps);
                return (
                  <button
                    key={suite.id}
                    type="button"
                    className={`suite-card ${selectedSuite?.id === suite.id ? "is-selected" : ""}`}
                    onClick={() => setSelectedId(suite.id)}
                  >
                    <div className="suite-card-main">
                      <strong>{suite.name || tr("未命名套件")}</strong>
                      <small>
                        {enabledSteps.length} {tr("步")} · {suiteStages.length}{" "}
                        {tr("阶段")} ·{" "}
                        {suite.repeatCount === 0
                          ? tr("持续循环")
                          : `${suite.repeatCount} ${tr("轮")}`}
                      </small>
                    </div>
                    {run && (
                      <span
                        className={`suite-status-tag ${suiteStatusClass(run.status)}`}
                      >
                        {suiteStatusLabel(run.status)}
                      </span>
                    )}
                  </button>
                );
              })
            )}
          </div>
        </section>

        <div className="suite-main-stack">
          {!selectedSuite ? (
            <section className="panel feature-section">
              <div className="panel-heading">
                <div>
                  <ListChecks size={17} />
                  <h2>{tr("创建或选择测试套件")}</h2>
                </div>
                <Button type="button" onClick={createSuite}>
                  <Plus size={14} />
                  {tr("新建套件")}
                </Button>
              </div>
              <p className="help-text">
                {tr(
                  "可将登录握手、常态周期心跳、故障注入与恢复等多个发送用例串联或并联为一键执行的自动化回归套件，并导出 Excel / JSON 测试报告。",
                )}
              </p>
            </section>
          ) : (
            <>
              <section className="panel feature-section">
                <div className="panel-heading">
                  <div>
                    <ListChecks size={17} />
                    <h2>{selectedSuite.name || tr("未命名套件")}</h2>
                  </div>
                  <div className="row" style={{ flexWrap: "wrap" }}>
                    {suiteLocked ? (
                      <Button
                        type="button"
                        variant="destructive"
                        onClick={() => void suiteRuntime.stop(selectedSuite.id)}
                      >
                        <Square size={14} />
                        {tr("停止套件")}
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        disabled={
                          projectSuiteActive ||
                          !selectedSuite.steps.some((s) => s.enabled)
                        }
                        onClick={() => void handleStart()}
                      >
                        <Play size={14} />
                        {tr("启动套件")}
                      </Button>
                    )}
                    <Button
                      type="button"
                      variant="outline"
                      disabled={suiteLocked || suites.length >= 100}
                      onClick={() => duplicateSuite(selectedSuite)}
                    >
                      <Copy size={14} />
                      {tr("复制套件")}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={suiteLocked}
                      onClick={() => deleteSuite(selectedSuite.id)}
                    >
                      <Trash2 size={14} />
                      {tr("删除套件")}
                    </Button>
                  </div>
                </div>

                <div className="suite-form-grid">
                  <label>
                    {tr("套件名称")}
                    <Input
                      aria-label={tr("套件名称")}
                      disabled={suiteLocked}
                      maxLength={120}
                      value={selectedSuite.name}
                      placeholder={tr("例如：整车启动与故障恢复回归")}
                      onChange={(e) =>
                        updateSelectedSuite((s) => ({
                          ...s,
                          name: e.target.value,
                        }))
                      }
                    />
                  </label>
                  <label>
                    {tr("循环轮次（0 为持续循环）")}
                    <Input
                      aria-label={tr("循环轮次（0 为持续循环）")}
                      type="number"
                      min={0}
                      max={1000}
                      disabled={suiteLocked}
                      value={selectedSuite.repeatCount}
                      onChange={(e) => {
                        const raw = Number(e.target.value);
                        const clamped = Number.isFinite(raw)
                          ? Math.max(0, Math.min(1000, Math.trunc(raw)))
                          : 1;
                        updateSelectedSuite((s) => ({
                          ...s,
                          repeatCount: clamped,
                        }));
                      }}
                    />
                  </label>
                  <label>
                    {tr("失败策略")}
                    <Select
                      disabled={suiteLocked}
                      value={selectedSuite.stopOnFailure ? "stop" : "continue"}
                      onValueChange={(v) =>
                        updateSelectedSuite((s) => ({
                          ...s,
                          stopOnFailure: v !== "continue",
                        }))
                      }
                    >
                      <SelectTrigger aria-label={tr("失败策略")}>
                        {selectedSuite.stopOnFailure
                          ? tr("遇失败立即终止")
                          : tr("记录失败并继续")}
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="stop">
                          {tr("遇失败立即终止")}
                        </SelectItem>
                        <SelectItem value="continue">
                          {tr("记录失败并继续")}
                        </SelectItem>
                      </SelectContent>
                    </Select>
                  </label>
                  <label>
                    {tr("套件说明")}
                    <Input
                      aria-label={tr("套件说明")}
                      disabled={suiteLocked}
                      maxLength={1000}
                      value={selectedSuite.description}
                      placeholder={tr("可选：记录回归目标或前置条件")}
                      onChange={(e) =>
                        updateSelectedSuite((s) => ({
                          ...s,
                          description: e.target.value,
                        }))
                      }
                    />
                  </label>
                </div>
              </section>

              <section className="panel suite-steps-panel">
                <div className="panel-heading">
                  <div>
                    <Layers size={17} />
                    <h2>{tr("编排步骤")}</h2>
                    <span className="subtle">
                      {stages.length} {tr("个执行阶段")} ·{" "}
                      {selectedSuite.steps.filter((s) => s.enabled).length} /{" "}
                      {selectedSuite.steps.length} {tr("步已启用")}
                    </span>
                  </div>
                  <div className="row" style={{ flexWrap: "wrap", gap: 10 }}>
                    <div
                      className="suite-view-switch"
                      role="group"
                      aria-label={tr("编排视图模式")}
                    >
                      <button
                        type="button"
                        className={viewMode === "canvas" ? "is-active" : ""}
                        aria-pressed={viewMode === "canvas"}
                        onClick={() => setViewMode("canvas")}
                      >
                        <GitBranch size={13} />
                        {tr("画布编排")}
                      </button>
                      <button
                        type="button"
                        className={viewMode === "table" ? "is-active" : ""}
                        aria-pressed={viewMode === "table"}
                        onClick={() => {
                          setCanvasFullscreen(false);
                          setViewMode("table");
                        }}
                      >
                        <List size={13} />
                        {tr("表格视图")}
                      </button>
                    </div>
                    {viewMode === "canvas" && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => setCanvasFullscreen(true)}
                      >
                        <Expand size={14} />
                        {tr("全屏画布")}
                      </Button>
                    )}
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={
                        suiteLocked || selectedSuite.steps.length >= 200
                      }
                      onClick={addStep}
                    >
                      <Plus size={14} />
                      {tr("添加步骤")}
                    </Button>
                  </div>
                </div>

                {viewMode === "canvas" ? (
                  <SuiteCanvasEditor
                    suite={selectedSuite}
                    cases={project.cases}
                    locked={suiteLocked}
                    canStart={
                      !projectSuiteActive &&
                      selectedSuite.steps.some((s) => s.enabled)
                    }
                    fullscreen={canvasFullscreen}
                    onFullscreenChange={setCanvasFullscreen}
                    onStartSuite={() => void handleStart()}
                    onStopSuite={() => void suiteRuntime.stop(selectedSuite.id)}
                    onAddStep={addStep}
                    currentRun={currentRun}
                    errorBanner={errorBanner}
                    onChangeSuite={updateSelectedSuite}
                    onError={setError}
                  />
                ) : selectedSuite.steps.length === 0 ? (
                  <p className="help-text suite-panel-empty">
                    {tr("暂无步骤，请点击「添加步骤」将发送用例加入编排队列。")}
                  </p>
                ) : (
                  <div className="suite-table-scroll">
                    <table className="feature-table suite-steps-table">
                      <thead>
                        <tr>
                          <th className="is-center suite-col-check">
                            {tr("启用")}
                          </th>
                          <th className="is-center suite-col-stage">
                            {tr("执行阶段")}
                          </th>
                          <th>{tr("执行衔接")}</th>
                          <th>{tr("发送用例")}</th>
                          <th>{tr("单步限时 (ms)")}</th>
                          <th>{tr("步骤后等待 (ms)")}</th>
                          <th>{tr("步骤备注")}</th>
                          <th className="is-center suite-col-actions">
                            {tr("操作")}
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {selectedSuite.steps.map((step, idx) => {
                          const stageInfo = stageMap.get(step.id);
                          const targetCase = casesById.get(step.caseId);
                          const unbounded = targetCase
                            ? isCaseUnbounded(targetCase)
                            : false;
                          const isFirstEnabled =
                            step.enabled && step.id === firstEnabledStepId;
                          return (
                            <tr key={step.id}>
                              <td className="is-center">
                                <input
                                  type="checkbox"
                                  aria-label={`${tr("启用步骤")} ${idx + 1}`}
                                  disabled={suiteLocked}
                                  checked={step.enabled}
                                  onChange={(e) =>
                                    patchStep(step.id, (st) => ({
                                      ...st,
                                      enabled: e.target.checked,
                                    }))
                                  }
                                />
                              </td>
                              <td className="is-center">
                                {stageInfo ? (
                                  <span
                                    className={`suite-stage-badge ${stageInfo.parallel ? "is-parallel" : ""}`}
                                  >
                                    {tr("阶段")} {stageInfo.stageNumber}
                                    {stageInfo.parallel
                                      ? ` · ${tr("并行")}`
                                      : ""}
                                  </span>
                                ) : (
                                  <span className="suite-status-tag">
                                    {tr("已跳过")}
                                  </span>
                                )}
                              </td>
                              <td className="suite-col-mode">
                                <Select
                                  disabled={
                                    suiteLocked ||
                                    !step.enabled ||
                                    isFirstEnabled
                                  }
                                  value={
                                    !isFirstEnabled && step.withPrevious
                                      ? "parallel"
                                      : "serial"
                                  }
                                  onValueChange={(v) =>
                                    patchStep(
                                      step.id,
                                      (st) => ({
                                        ...st,
                                        withPrevious: v === "parallel",
                                      }),
                                      true,
                                    )
                                  }
                                >
                                  <SelectTrigger
                                    aria-label={`${tr("执行衔接")} ${idx + 1}`}
                                  >
                                    {isFirstEnabled
                                      ? tr("串行（首步）")
                                      : step.withPrevious
                                        ? tr("并行（与上一步同时）")
                                        : tr("串行（待上一步完成）")}
                                  </SelectTrigger>
                                  <SelectContent>
                                    <SelectItem value="serial">
                                      {tr("串行（待上一步完成）")}
                                    </SelectItem>
                                    <SelectItem value="parallel">
                                      {tr("并行（与上一步同时）")}
                                    </SelectItem>
                                  </SelectContent>
                                </Select>
                              </td>
                              <td className="suite-col-case">
                                <Select
                                  disabled={suiteLocked}
                                  value={step.caseId}
                                  onValueChange={(nextCaseId) => {
                                    if (!nextCaseId) return;
                                    const nextCase = casesById.get(nextCaseId);
                                    patchStep(step.id, (st) => ({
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
                                    aria-label={`${tr("发送用例")} ${idx + 1}`}
                                  >
                                    {targetCase
                                      ? `${targetCase.name} (${caseModeSummary(targetCase)})`
                                      : tr("用例不存在")}
                                  </SelectTrigger>
                                  <SelectContent>
                                    {project.cases.map((c) => (
                                      <SelectItem key={c.id} value={c.id}>
                                        {c.name} ({caseModeSummary(c)})
                                      </SelectItem>
                                    ))}
                                  </SelectContent>
                                </Select>
                              </td>
                              <td className="suite-col-number">
                                <Input
                                  type="number"
                                  min={100}
                                  max={86400000}
                                  disabled={suiteLocked}
                                  aria-label={`${tr("单步限时 (ms)")} ${idx + 1}`}
                                  value={step.durationMs ?? ""}
                                  placeholder={
                                    unbounded
                                      ? tr("必填，如 5000")
                                      : tr("按次数结束")
                                  }
                                  onChange={(e) => {
                                    const raw = e.target.value.trim();
                                    if (!raw) {
                                      patchStep(step.id, (st) => ({
                                        ...st,
                                        durationMs: undefined,
                                      }));
                                      return;
                                    }
                                    const num = Number(raw);
                                    if (Number.isFinite(num)) {
                                      patchStep(step.id, (st) => ({
                                        ...st,
                                        durationMs: Math.max(
                                          100,
                                          Math.min(86400000, Math.trunc(num)),
                                        ),
                                      }));
                                    }
                                  }}
                                />
                              </td>
                              <td className="suite-col-delay">
                                <Input
                                  type="number"
                                  min={0}
                                  max={86400000}
                                  disabled={suiteLocked}
                                  aria-label={`${tr("步骤后等待 (ms)")} ${idx + 1}`}
                                  value={step.delayAfterMs}
                                  onChange={(e) => {
                                    const num = Number(e.target.value);
                                    patchStep(step.id, (st) => ({
                                      ...st,
                                      delayAfterMs: Number.isFinite(num)
                                        ? Math.max(
                                            0,
                                            Math.min(86400000, Math.trunc(num)),
                                          )
                                        : 0,
                                    }));
                                  }}
                                />
                              </td>
                              <td className="suite-col-note">
                                <Input
                                  disabled={suiteLocked}
                                  maxLength={500}
                                  aria-label={`${tr("步骤备注")} ${idx + 1}`}
                                  value={step.note ?? ""}
                                  placeholder={tr("可选备注")}
                                  onChange={(e) =>
                                    patchStep(step.id, (st) => ({
                                      ...st,
                                      note: e.target.value || undefined,
                                    }))
                                  }
                                />
                              </td>
                              <td className="is-center suite-col-actions">
                                <div className="suite-step-controls">
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon-sm"
                                    disabled={suiteLocked || idx === 0}
                                    title={tr("上移步骤")}
                                    aria-label={tr("上移步骤")}
                                    onClick={() => moveStep(idx, -1)}
                                  >
                                    <ArrowUp size={14} />
                                  </Button>
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon-sm"
                                    disabled={
                                      suiteLocked ||
                                      idx === selectedSuite.steps.length - 1
                                    }
                                    title={tr("下移步骤")}
                                    aria-label={tr("下移步骤")}
                                    onClick={() => moveStep(idx, 1)}
                                  >
                                    <ArrowDown size={14} />
                                  </Button>
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon-sm"
                                    disabled={
                                      suiteLocked ||
                                      selectedSuite.steps.length >= 200
                                    }
                                    title={tr("复制步骤")}
                                    aria-label={tr("复制步骤")}
                                    onClick={() => duplicateStep(idx)}
                                  >
                                    <Copy size={14} />
                                  </Button>
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon-sm"
                                    disabled={suiteLocked}
                                    title={tr("删除步骤")}
                                    aria-label={tr("删除步骤")}
                                    onClick={() => removeStep(step.id)}
                                  >
                                    <Trash2 size={14} />
                                  </Button>
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              <section className="panel suite-report-panel">
                <div className="panel-heading">
                  <div>
                    <ListChecks size={17} />
                    <h2>{tr("执行进度与测试报告")}</h2>
                  </div>
                  <div className="row" style={{ flexWrap: "wrap" }}>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={!currentRun || exporting}
                      onClick={() => void handleExportExcel()}
                    >
                      <FileSpreadsheet size={14} />
                      {exporting ? tr("导出中…") : tr("导出 Excel 报告")}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={!currentRun}
                      onClick={() => void handleExportJson()}
                    >
                      <FileJson size={14} />
                      {tr("导出 JSON 报告")}
                    </Button>
                  </div>
                </div>

                {!currentRun ? (
                  <p className="help-text suite-panel-empty">
                    {tr(
                      "尚未运行此测试套件。配置好步骤后点击「启动套件」开始自动编排测试。",
                    )}
                  </p>
                ) : (
                  <>
                    <div className="suite-progress-bar is-flush">
                      <div
                        className="row"
                        style={{ flexWrap: "wrap", gap: 10 }}
                      >
                        <span
                          className={`suite-status-tag ${suiteStatusClass(currentRun.status)}`}
                        >
                          {suiteStatusLabel(currentRun.status)}
                        </span>
                        <strong>{currentRun.message}</strong>
                      </div>
                      <div
                        className="row"
                        style={{ flexWrap: "wrap", gap: 14 }}
                      >
                        <span>
                          {tr("轮次")}:{" "}
                          <b>
                            {currentRun.currentRound}
                            {currentRun.totalRounds
                              ? ` / ${currentRun.totalRounds}`
                              : ` (${tr("持续")})`}
                          </b>
                        </span>
                        <span>
                          {tr("阶段")}:{" "}
                          <b>
                            {currentRun.currentStage} / {currentRun.totalStages}
                          </b>
                        </span>
                        <span>
                          TX: <b>{currentRun.tx}</b>
                        </span>
                        <span>
                          RX: <b>{currentRun.rx}</b>
                        </span>
                        <span>
                          {tr("发送字节")}:{" "}
                          <b>{formatBytes(currentRun.txBytes)}</b>
                        </span>
                        <span>
                          {tr("错误")}: <b>{currentRun.errors}</b>
                        </span>
                      </div>
                    </div>

                    <div className="suite-table-scroll">
                      <table className="feature-table suite-report-table">
                        <thead>
                          <tr>
                            <th className="is-center">{tr("轮次")}</th>
                            <th className="is-center">{tr("阶段")}</th>
                            <th>{tr("发送用例")}</th>
                            <th className="is-center">{tr("判定结果")}</th>
                            <th>{tr("开始 / 结束")}</th>
                            <th>{tr("耗时")}</th>
                            <th>TX / RX</th>
                            <th>{tr("发送字节")}</th>
                            <th>{tr("结果说明")}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {liveRows.map((row) => (
                            <tr key={`${row.round}:${row.stepId}`}>
                              <td className="is-center">{row.round}</td>
                              <td className="is-center">
                                <span
                                  className={`suite-stage-badge ${row.parallel ? "is-parallel" : ""}`}
                                >
                                  {row.stageNumber}
                                  {row.parallel ? ` · ${tr("并行")}` : ""}
                                </span>
                              </td>
                              <td>
                                <strong>{row.caseName}</strong>
                                {row.note && <small>{row.note}</small>}
                              </td>
                              <td className="is-center">
                                <span
                                  className={`suite-status-tag ${suiteStatusClass(row.status)}`}
                                >
                                  {suiteStatusLabel(row.status)}
                                </span>
                              </td>
                              <td>
                                {formatStamp(row.startedAt)} →{" "}
                                {formatStamp(row.endedAt)}
                              </td>
                              <td>{formatDuration(row.durationMs)}</td>
                              <td>
                                {row.tx} / {row.rx}
                                {row.errors > 0 && (
                                  <small className="error-text">
                                    {tr("错误")}: {row.errors}
                                  </small>
                                )}
                              </td>
                              <td>{formatBytes(row.txBytes)}</td>
                              <td>{row.message}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </>
                )}
              </section>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
