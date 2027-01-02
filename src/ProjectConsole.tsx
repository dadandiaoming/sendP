import EndpointMonitor from "./EndpointMonitor";
import FleetMonitor from "./FleetMonitor";
import { translate as tr, locale } from "./language";
import CaseSimulation, { scheduleStamp, trainLabel } from "./CaseSimulation";
import { targetKey, targetName } from "./caseRunner";
import { validateFleetTargets, remapScenario } from "./simulation";
import { CalendarClock } from "lucide-react";
import { usePointCatalog } from "./usePointCatalog";
import { invoke, isTauri } from "@tauri-apps/api/core";
import SignalGeneratorEditor from "./SignalGeneratorEditor";
import { generatorLabel } from "./signalGenerators";
import GenerationPreview from "./GenerationPreview";
import { useEffect, useMemo, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import {
  Settings2,
  Activity,
  ArrowLeft,
  Copy,
  Download,
  Play,
  Plus,
  Square,
  Trash2,
} from "lucide-react";
import type { Workspace } from "./types";
import {
  actualSignalValue,
  buildCasePayload,
  buildKafkaCasePayload,
  caseKey,
  caseSignals,
  detectTemplateProjectId,
  newCase,
  caseConnectionIds,
  resolveKafkaProjectId,
  resolveKafkaTrainId,
} from "./projectModel";
import { connectionaddressSummary } from "./projectWorkflow";
import type { CaseSignal, Project, SendCase } from "./projectModel";
import { pruneSuiteEdges } from "./testSuite";
import type { Pma8tSignal } from "./pma8tSignals";
import { caseStatusNames, isCaseActive } from "./useCaseRuntime";
import type { CaseRun, useCaseRuntime } from "./useCaseRuntime";
import { TrafficRateChart } from "./WorkbenchCharts";
import { trafficSamples } from "./workbenchChartData";
import CaseSignalCharts from "./CaseSignalCharts";
import CaseVariables from "./CaseVariables";
import JsonMessageLog from "./JsonMessageLog";
import { formatJsonMessage, validateJsonMessage } from "./jsonMessages";
import { Textarea } from "@/components/ui/textarea";
import ConsoleDashboard from "./ConsoleDashboard";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

type Props = {
  ws: Workspace;
  setWs: Dispatch<SetStateAction<Workspace>>;
  runtime: Omit<ReturnType<typeof useCaseRuntime>, "getRun"> & {
    getRun?: ReturnType<typeof useCaseRuntime>["getRun"];
  };
  suiteLocked?: boolean;
  editConnection: (id: string) => void;
  editTemplate: (id: string) => void;
  exportWorkspace: () => void;
  projectId: string;
  view: "overview" | "cases" | "values" | "events";
  onViewChange: (view: "overview" | "cases" | "values" | "events") => void;
  initialDetail?: { projectId: string; caseId: string } | null;
};
const stamp = (time?: number) =>
  time ? new Date(time).toLocaleTimeString(locale(), { hour12: false }) : "—";
const bytes = (n: number) =>
  n >= 1048576
    ? `${(n / 1048576).toFixed(1)} MiB`
    : n >= 1024
      ? `${(n / 1024).toFixed(1)} KiB`
      : `${n} B`;
const protocolNames: Record<string, string> = {
  websocket: "WebSocket",
  kafka: "Kafka",
  "tcp-client": "TCP 客户端",
  "tcp-server": "TCP 服务端",
  udp: "UDP",
};
const statusOf = (run?: CaseRun) => run?.status ?? "idle";

export default function ProjectConsole({
  ws,
  setWs,
  runtime,
  suiteLocked = false,
  editConnection,
  editTemplate,
  exportWorkspace,
  projectId,
  view,
  onViewChange,
  initialDetail = null,
}: Props) {
  const projects = (ws.projects ?? []).filter((p) => p.id === projectId);
  const scope = projectId;
  const [targetId, setTargetId] = useState("");
  const [detail, setDetail] = useState<{
    projectId: string;
    caseId: string;
  } | null>(initialDetail);
  const [jsonStatus, setJsonStatus] = useState("");
  const [draft, setDraft] = useState<SendCase | null>(() => {
    if (!initialDetail) return null;
    const item = ws.projects
      ?.find((p) => p.id === initialDetail.projectId)
      ?.cases.find((c) => c.id === initialDetail.caseId);
    return item ? structuredClone(item) : null;
  });
  const projectTemplate = ws.templates.find(
    (t) => t.id === projects[0]?.templateId,
  );
  const catalog = usePointCatalog(projectTemplate);
  const metadata = catalog.signals;
  const loadError = catalog.error;
  const [error, setError] = useState("");
  useEffect(() => {
    if (error)
      document
        .querySelector(".project-console .console-error")
        ?.scrollIntoView({ block: "nearest" });
  }, [error]);
  const [statusFilter, setStatusFilter] = useState("");
  const [query, setQuery] = useState("");
  const [checked, setChecked] = useState<string[]>([]);
  const [chartCaseKey, setChartCaseKey] = useState<string | null>(null);
  const [signalQuery, setSignalQuery] = useState("");
  const [signalKind, setSignalKind] = useState("");
  const [system, setSystem] = useState("");
  const [selectedOnly, setSelectedOnly] = useState(false);
  const [signalPage, setSignalPage] = useState(0);
  const [comparePage, setComparePage] = useState(0);
  const [casePage, setCasePage] = useState(0);
  const [compareQuery, setCompareQuery] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<{
    projectId: string;
    caseId?: string;
  } | null>(null);
  const definitions = useMemo(
    () =>
      new Map(
        projectTemplate
          ? [
              [
                projectTemplate.id,
                caseSignals(projectTemplate, metadata, catalog.table),
              ],
            ]
          : [],
      ),
    [projectTemplate, metadata, catalog.table],
  );
  const rows = projects.flatMap((project) =>
    project.cases.map((item) => ({
      project,
      item,
      key: caseKey(project.id, item.id),
      plan: runtime.schedules[caseKey(project.id, item.id)],
      run: runtime.runs[caseKey(project.id, item.id)],
    })),
  );
  const scoped = rows.filter((row) => !scope || row.project.id === scope);
  const visible = scoped.filter(
    (row) =>
      (!statusFilter ||
        (statusFilter === "active"
          ? isCaseActive(row.run)
          : row.plan && !isCaseActive(row.run)
            ? statusFilter === "scheduled"
            : statusOf(row.run) === statusFilter)) &&
      `${row.project.name} ${row.item.name} ${row.item.fleet?.numbers ?? ""}`
        .toLowerCase()
        .includes(query.toLowerCase()),
  );
  const observedChartKey =
    chartCaseKey ??
    scoped.find((row) => isCaseActive(row.run))?.key ??
    scoped[0]?.key ??
    "";
  const observedCase = scoped.find((row) => row.key === observedChartKey);
  useEffect(() => {
    if (chartCaseKey === null && observedChartKey)
      setChartCaseKey(observedChartKey);
  }, [chartCaseKey, observedChartKey]);
  const currentCasePage = Math.min(
    casePage,
    Math.max(0, Math.ceil(visible.length / 30) - 1),
  );
  const project = projects.find((p) => p.id === (detail?.projectId ?? scope));
  const savedCase = project?.cases.find((c) => c.id === detail?.caseId);
  const template = ws.templates.find((t) => t.id === project?.templateId);
  const signals = definitions.get(template?.id ?? "") ?? [];
  const run = detail
    ? runtime.runs[caseKey(detail.projectId, detail.caseId)]
    : undefined;
  const plan = detail
    ? runtime.schedules[caseKey(detail.projectId, detail.caseId)]
    : undefined;
  const locked = isCaseActive(run) || !!plan;
  const observedRun =
    run?.targets?.find((t) => targetKey(t) === targetId) ??
    run?.targets?.[0] ??
    run;
  const draftTargets = useMemo(
    () =>
      draft
        ? ws.connections.filter((c) => caseConnectionIds(draft).includes(c.id))
        : [],
    [ws.connections, draft],
  );
  const draftHasKafka = draftTargets.some((c) => c.protocol === "kafka");
  const draftKafkaOnly =
    draftTargets.length > 0 &&
    draftTargets.every((c) => c.protocol === "kafka");
  const firstKafkaTarget = draftTargets.find((c) => c.protocol === "kafka");
  const dirty = !!draft && JSON.stringify(draft) !== JSON.stringify(savedCase);
  const missingExcel = template?.mode === "excel" && !template.signalTable;
  const signalReady =
    !!template &&
    !missingExcel &&
    (draft?.jsonText !== undefined ||
      !(template.signalTable || template.profile === "pma8t-v08") ||
      metadata.length > 0);
  const systems = useMemo(
    () => [...new Set(signals.map((s) => s.system))],
    [signals],
  );
  const signalKinds = useMemo(
    () =>
      [...new Set(signals.map((s) => s.kind))].sort((a, b) =>
        a.localeCompare(b, "en", { numeric: true }),
      ),
    [signals],
  );
  const batchVids = useMemo(() => {
    const parts = signalQuery
      .trim()
      .split(/[\s,，;；、]+/)
      .filter(Boolean);
    return parts.length > 1 && parts.every((id) => /^\d+$/.test(id))
      ? new Set(parts)
      : null;
  }, [signalQuery]);
  const filteredSignals = useMemo(
    () =>
      signals.filter(
        (s) =>
          (!system || s.system === system) &&
          (!signalKind || s.kind === signalKind) &&
          (!selectedOnly || (draft && Object.hasOwn(draft.signals, s.key))) &&
          (batchVids
            ? !!s.pma && batchVids.has(s.pma.id)
            : `${s.name} ${s.description}`
                .toLowerCase()
                .includes(signalQuery.toLowerCase())),
      ),
    [signals, system, signalKind, selectedOnly, draft, signalQuery, batchVids],
  );
  const signalKeys = new Set(signals.map((s) => s.key));
  const missingKeys = Object.keys(draft?.signals ?? {}).filter(
    (key) => !signalKeys.has(key),
  );
  const lastSignalPage = Math.max(
    0,
    Math.ceil(filteredSignals.length / 30) - 1,
  );
  const currentSignalPage = Math.min(signalPage, lastSignalPage);
  const active = scoped.filter((row) => isCaseActive(row.run));
  const unscheduled = scoped.filter(
    (row) => !row.plan || isCaseActive(row.run),
  );
  const scheduledCount = scoped.length - unscheduled.length;
  const counts = [
    ...(scheduledCount
      ? [{ key: "scheduled", label: tr("已预约"), value: scheduledCount }]
      : []),
    { key: "active", label: tr("执行中"), value: active.length },
    {
      key: "idle",
      label: tr("未运行"),
      value: unscheduled.filter((row) => !row.run).length,
    },
    {
      key: "completed",
      label: tr("已完成"),
      value: unscheduled.filter((row) => row.run?.status === "completed")
        .length,
    },
    {
      key: "stopped",
      label: tr("已停止"),
      value: unscheduled.filter((row) => row.run?.status === "stopped").length,
    },
    {
      key: "failed",
      label: tr("失败"),
      value: unscheduled.filter((row) => row.run?.status === "failed").length,
    },
  ];
  const totals = scoped.reduce(
    (sum, row) => ({
      tx: sum.tx + (row.run?.tx ?? 0),
      rx: sum.rx + (row.run?.rx ?? 0),
      txBytes: sum.txBytes + (row.run?.txBytes ?? 0),
      errors: sum.errors + (row.run?.errors ?? 0),
    }),
    { tx: 0, rx: 0, txBytes: 0, errors: 0 },
  );
  const samples = Array.from({ length: 60 }, (_, i) => ({
    second: Math.floor(runtime.now / 1000) - 60 + i,
    tx: 0,
    rx: 0,
  }));
  for (const row of scoped)
    for (const sample of trafficSamples(
      row.run?.traffic,
      Math.floor(runtime.now / 1000),
    )) {
      const target = samples.find((s) => s.second === sample.second);
      if (target) {
        target.tx += sample.tx;
        target.rx += sample.rx;
      }
    }
  const ranked = [...scoped]
    .filter((row) => row.run?.tx)
    .sort((a, b) => b.run.tx - a.run.tx)
    .slice(0, 8);
  const recent = scoped
    .flatMap((row) =>
      [
        ...(row.run?.events ?? []),
        ...runtime.scheduleEvents.filter((e) => e.key === row.key),
      ]
        .filter((e) => !["tx", "rx"].includes(e.kind))
        .map((event) => ({ ...event, row })),
    )
    .sort((a, b) => b.timestamp - a.timestamp)
    .slice(0, view === "events" ? 100 : 8);
  const comparisons = scoped
    .filter((row) => checked.includes(row.key))
    .flatMap((row) =>
      (definitions.get(row.project.templateId) ?? [])
        .filter((s) => Object.hasOwn(row.item.signals, s.key))
        .map((signal) => ({ ...row, signal })),
    )
    .filter((row) =>
      `${row.item.name} ${row.signal.name} ${row.signal.description}`
        .toLowerCase()
        .includes(compareQuery.toLowerCase()),
    );
  const currentComparePage = Math.min(
    comparePage,
    Math.max(0, Math.ceil(comparisons.length / 30) - 1),
  );

  function changeProject(id: string, change: (project: Project) => Project) {
    setWs((old) => ({
      ...old,
      projects: (old.projects ?? []).map((p) => (p.id === id ? change(p) : p)),
    }));
  }
  function filterCases(status: string) {
    setStatusFilter(status);
    requestAnimationFrame(() =>
      document
        .querySelector(".console-cases")
        ?.scrollIntoView({ block: "start" }),
    );
  }
  function openCase(p: Project, item: SendCase) {
    setChartCaseKey(caseKey(p.id, item.id));
    onViewChange("cases");
    setTargetId("");
    setDetail({ projectId: p.id, caseId: item.id });
    setDraft(structuredClone(item));
    setError("");
    setSignalPage(0);
    setSystem("");
    setSignalKind("");
    setSignalQuery("");
    setSelectedOnly(false);
  }
  function addCase(p: Project, source?: SendCase) {
    if (p.cases.length >= 1000) {
      setError(tr("每个项目最多保存 1000 个用例。"));
      return;
    }
    if (!p.connectionIds.length) {
      setError(tr("请先为项目选择一个连接配置。"));
      return;
    }
    const next = source
      ? {
          ...structuredClone(source),
          id: crypto.randomUUID(),
          name: `${source.name} 副本`,
        }
      : newCase(p);
    if (
      !source &&
      ws.connections.find((c) => c.id === next.connectionId)?.protocol ===
        "websocket"
    )
      next.jsonText = "{}";
    changeProject(p.id, (old) => ({ ...old, cases: [...old.cases, next] }));
    openCase(p, next);
  }
  async function startCase(
    p: Project,
    item: SendCase,
    timed = !!item.schedule,
  ) {
    setError("");
    try {
      const t = ws.templates.find((t) => t.id === p.templateId);
      const ids = caseConnectionIds(item);
      const targets = ws.connections.filter(
        (c) => ids.includes(c.id) && p.connectionIds.includes(c.id),
      );
      if (!t || !ids.length || targets.length !== ids.length)
        throw new Error(
          tr("项目报文或用例通信地址不可用，请打开项目设置修复。"),
        );
      if (
        item.jsonText === undefined &&
        (t.signalTable || t.profile === "pma8t-v08") &&
        !metadata.length
      )
        throw new Error(tr("请等待全量信号表加载完成。"));
      const action = timed ? runtime.arm : runtime.start;
      await action(p.id, item, t, targets, definitions.get(t.id) ?? []);
    } catch (e) {
      setError(String(e));
    }
  }
  async function saveCase() {
    if (!project || !draft || !template || locked) return;
    try {
      const ids = caseConnectionIds(draft);
      if (!ids.length || ids.some((id) => !project.connectionIds.includes(id)))
        throw new Error(tr("请选择项目内的连接配置。"));
      const targets = ws.connections.filter((c) => ids.includes(c.id));
      if (draft.fleet) validateFleetTargets(draft.fleet, targets);
      if (
        draft.jsonText === undefined &&
        targets.some((c) => c.protocol === "websocket")
      )
        throw new Error(tr("WebSocket 用例请选择 JSON 消息模式。"));
      const kafkaTargets = targets.filter((c) => c.protocol === "kafka");
      const binaryTargets = targets.filter(
        (c) => c.protocol !== "kafka" && c.protocol !== "websocket",
      );
      if (binaryTargets.length || (!kafkaTargets.length && targets.length)) {
        const generatedPayload = buildCasePayload(template, draft, signals);
        if (
          generatedPayload.packet.generators?.length &&
          (isTauri() || Object.keys(draft.generators ?? {}).length)
        ) {
          if (!isTauri())
            throw new Error(tr("动态生成校验需要桌面端，请在桌面应用中保存。"));
          await invoke("build_packet", {
            request: generatedPayload.packet,
            suffix: "",
          });
        }
      }
      for (const kafkaTarget of kafkaTargets) {
        const kafkaPayload = buildKafkaCasePayload(
          template,
          draft,
          signals,
          kafkaTarget,
        );
        if (
          kafkaPayload.mode === "kafka-signals" &&
          kafkaPayload.packet.generators?.length &&
          (isTauri() || Object.keys(draft.generators ?? {}).length)
        ) {
          if (!isTauri())
            throw new Error(tr("动态生成校验需要桌面端，请在桌面应用中保存。"));
          await invoke("preview_payload", {
            payload: kafkaPayload,
            sequence: 0,
          });
        }
      }
      changeProject(project.id, (p) => ({
        ...p,
        cases: p.cases.map((c) =>
          c.id === draft.id ? structuredClone(draft) : c,
        ),
      }));
      setError("");
    } catch (e) {
      setError(String(e));
    }
  }
  function signalActual(current: CaseRun | undefined, signal: CaseSignal) {
    if (!current?.packet || !current.lastBytes.length) return "—";
    const snapshotSignal = current.signalIndex.get(signal.key);
    return snapshotSignal
      ? actualSignalValue(current.lastBytes, current.packet, snapshotSignal)
      : "—";
  }
  function removeConfirmed() {
    if (!deleteTarget || suiteLocked) return;
    if (deleteTarget.caseId) {
      if (
        runtime.schedules[
          caseKey(deleteTarget.projectId, deleteTarget.caseId)
        ] ||
        isCaseActive(
          runtime.runs[caseKey(deleteTarget.projectId, deleteTarget.caseId)],
        )
      )
        return;
      changeProject(deleteTarget.projectId, (p) => ({
        ...p,
        cases: p.cases.filter((c) => c.id !== deleteTarget.caseId),
        ...(p.suites
          ? {
              suites: p.suites.map((suite) => {
                const nextSteps = suite.steps.filter(
                  (step) => step.caseId !== deleteTarget.caseId,
                );
                return {
                  ...suite,
                  steps: nextSteps,
                  edges: pruneSuiteEdges(suite.edges, nextSteps),
                };
              }),
            }
          : {}),
      }));
      setDetail(null);
      setDraft(null);
    } else {
      if (
        rows.some(
          (r) =>
            r.project.id === deleteTarget.projectId &&
            (r.plan || isCaseActive(r.run)),
        )
      )
        return;
      setWs((old) => ({
        ...old,
        projects: old.projects?.filter((p) => p.id !== deleteTarget.projectId),
      }));
    }
    setDeleteTarget(null);
  }

  return (
    <div className={`project-console console-view-${view}`}>
      {view !== "overview" && (
        <div className="console-toolbar">
          <div className="console-context">
            <span className={`status-dot ${active.length ? "live" : ""}`} />
            <strong>{projects[0]?.name}</strong>
            <span>
              {projects[0]?.connectionIds.length ?? 0} {tr("个通信地址 ·")}{" "}
              {rows.length} {tr("个用例")}
            </span>
          </div>
          <div className="row">
            <Button variant="outline" onClick={exportWorkspace}>
              <Download size={14} />
              {tr("导出配置")}
            </Button>
          </div>
        </div>
      )}
      {(error || loadError) && (
        <div role="alert" className="console-error">
          {error || loadError}
          <Button variant="ghost" size="sm" onClick={() => setError("")}>
            {tr("关闭")}
          </Button>
        </div>
      )}
      {deleteTarget && (
        <div className="console-error" role="alert">
          {tr("删除")}
          {deleteTarget.caseId ? tr("用例") : tr("项目及其用例")}
          {tr("配置？")}
          <Button variant="destructive" size="sm" onClick={removeConfirmed}>
            {tr("确认删除")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setDeleteTarget(null)}
          >
            {tr("取消")}
          </Button>
        </div>
      )}
      {!(detail && view === "cases") ? (
        <>
          {view === "overview" && (
            <>
              <ConsoleDashboard
                states={counts}
                totals={totals}
                samples={samples}
                ranked={ranked.map((row) => ({
                  key: row.key,
                  name: row.item.name,
                  tx: row.run.tx,
                }))}
                filter={filterCases}
                observe={(key) => {
                  setChartCaseKey(key);
                  requestAnimationFrame(() =>
                    document
                      .querySelector(".case-signal-charts")
                      ?.scrollIntoView({ block: "start" }),
                  );
                }}
                errors={() => onViewChange("events")}
              />
              <EndpointMonitor
                connections={ws.connections.filter((c) =>
                  (project?.connectionIds ?? []).includes(c.id),
                )}
                rows={scoped}
                now={runtime.now}
                onEditConnection={editConnection}
                onObserveCase={(key) => {
                  setChartCaseKey(key);
                  requestAnimationFrame(() =>
                    document
                      .querySelector(".case-signal-charts")
                      ?.scrollIntoView({ block: "start" }),
                  );
                }}
              />
              <FleetMonitor
                rows={scoped}
                now={runtime.now}
                inspect={(key, target) => {
                  const row = scoped.find((r) => r.key === key);
                  if (row) {
                    openCase(row.project, row.item);
                    setTargetId(targetKey(target));
                  }
                }}
              />
              <CaseSignalCharts
                caseContext={
                  <>
                    <div className="trace-case-identity">
                      <strong>
                        {observedCase?.item.name ??
                          tr("请选择要观察和操作的用例")}
                      </strong>
                      {observedCase && (
                        <span
                          className={`case-status state-${statusOf(observedCase.run)}`}
                        >
                          {observedCase.plan && !isCaseActive(observedCase.run)
                            ? tr("已预约")
                            : tr(caseStatusNames[statusOf(observedCase.run)])}
                        </span>
                      )}
                      <span>
                        {tr("最近发送")} {stamp(observedCase?.run?.lastTxAt)}
                      </span>
                      {observedCase?.plan && (
                        <span>
                          {tr("下次启动")}{" "}
                          {scheduleStamp(observedCase.plan.startAt)}
                        </span>
                      )}
                    </div>
                    {observedCase && (
                      <p className="trace-case-destinations">
                        {tr("发送至：")}
                        {ws.connections
                          .filter((c) =>
                            caseConnectionIds(observedCase.item).includes(c.id),
                          )
                          .map((c) =>
                            c.protocol === "tcp-server"
                              ? `${c.name}（监听 ${c.localHost}:${c.localPort}，向已连接客户端发送）`
                              : `${c.name}（${connectionaddressSummary(c)}）`,
                          )
                          .join("、") || tr("未配置地址")}{" "}
                        {tr("· 间隔")} {observedCase.item.intervalMs} ms ·{" "}
                        {observedCase.item.count
                          ? `${observedCase.item.count}${tr(" 次")}`
                          : tr("持续发送")}
                      </p>
                    )}
                    <p className="trace-case-help">
                      {tr(
                        "启停操作作用于此用例的全部发送地址；下方“观察列车与地址”可多选，一起叠加对比实际信号曲线。",
                      )}
                    </p>
                  </>
                }
                caseActions={
                  <>
                    {!scoped.length ? (
                      <Button
                        onClick={() => project && addCase(project)}
                        disabled={!project}
                      >
                        <Plus size={13} />
                        {tr("新建用例")}
                      </Button>
                    ) : (
                      <Button
                        aria-label={
                          observedCase
                            ? `${observedCase.item.schedule ? tr("启用定时") : tr("启动用例")} ${observedCase.item.name}`
                            : tr("启动用例")
                        }
                        disabled={
                          !observedCase ||
                          !runtime.ready ||
                          !!observedCase.plan ||
                          isCaseActive(observedCase.run) ||
                          !(
                            observedCase?.item.jsonText !== undefined ||
                            signalReady
                          )
                        }
                        onClick={() =>
                          observedCase &&
                          void startCase(
                            observedCase.project,
                            observedCase.item,
                          )
                        }
                      >
                        {observedCase?.item.schedule ? (
                          <>
                            <CalendarClock size={13} />
                            {tr("启用定时")}
                          </>
                        ) : (
                          <>
                            <Play size={13} />
                            {tr("启动用例")}
                          </>
                        )}
                      </Button>
                    )}
                    <Button
                      variant="outline"
                      aria-label={
                        observedCase
                          ? `${observedCase.plan ? "取消定时并停止" : tr("停止用例")} ${observedCase.item.name}`
                          : tr("停止用例")
                      }
                      disabled={
                        !observedCase ||
                        (!observedCase.plan &&
                          !isCaseActive(observedCase.run)) ||
                        observedCase.run?.status === "stopping"
                      }
                      onClick={() =>
                        observedCase && void runtime.stop(observedCase.key)
                      }
                    >
                      <Square size={13} />
                      {observedCase?.plan
                        ? isCaseActive(observedCase.run)
                          ? tr("停止并取消")
                          : tr("取消定时")
                        : tr("停止用例")}
                    </Button>
                    <Button
                      variant="outline"
                      disabled={!observedCase}
                      aria-label={
                        observedCase
                          ? `${tr("配置用例 ")}${observedCase.item.name}`
                          : tr("配置用例")
                      }
                      onClick={() =>
                        observedCase &&
                        openCase(observedCase.project, observedCase.item)
                      }
                    >
                      {tr("配置用例")}
                    </Button>
                    <Button
                      variant="outline"
                      disabled={!observedCase}
                      onClick={() => {
                        if (observedCase)
                          setChecked((old) =>
                            old.includes(observedCase.key)
                              ? old
                              : [...old, observedCase.key],
                          );
                        onViewChange("values");
                      }}
                    >
                      {tr("信号值对照")}
                    </Button>
                  </>
                }
                cases={scoped.map((row) => ({
                  key: row.key,
                  item: row.item,
                  run: row.run,
                  signals:
                    row.item.jsonText !== undefined
                      ? []
                      : (definitions.get(row.project.templateId) ?? []),
                }))}
                selectedKey={observedChartKey}
                onSelect={(key) => {
                  setChartCaseKey(key);
                  if (key && !checked.includes(key))
                    setChecked((old) => [...old, key]);
                }}
                connections={ws.connections}
                now={runtime.now}
              />
              {(observedCase?.item.jsonText !== undefined ||
                (observedCase &&
                  ws.connections.some(
                    (c) =>
                      caseConnectionIds(observedCase.item).includes(c.id) &&
                      c.protocol === "kafka",
                  ))) && (
                <JsonMessageLog
                  run={observedCase.run?.targets?.[0] ?? observedCase.run}
                />
              )}
            </>
          )}
          {(view === "overview" || view === "cases" || view === "values") && (
            <section className="panel console-cases">
              <div className="panel-heading">
                <div>
                  <h2>
                    {view === "overview" ? tr("用例运行状态") : tr("发送用例")}
                  </h2>
                  <span className="subtle">
                    {visible.length} / {scoped.length}
                  </span>
                </div>
                <div className="row">
                  <Button
                    variant="outline"
                    disabled={
                      !checked.some(
                        (key) =>
                          runtime.schedules[key] ||
                          isCaseActive(runtime.runs[key]),
                      )
                    }
                    onClick={() => {
                      for (const key of checked) void runtime.stop(key);
                    }}
                  >
                    <Square size={13} />
                    {checked.some((key) => runtime.schedules[key])
                      ? tr("停止所选并取消定时")
                      : tr("停止所选")}
                  </Button>
                  <Button
                    disabled={!project}
                    onClick={() => project && addCase(project)}
                  >
                    <Plus size={14} />
                    {tr("新建用例")}
                  </Button>
                </div>
              </div>
              <div className="console-filters">
                <Input
                  aria-label={tr("搜索用例")}
                  placeholder={tr("搜索项目或用例名称")}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
                <Select
                  value={statusFilter || "all"}
                  onValueChange={(v) => setStatusFilter(v === "all" ? "" : v)}
                >
                  <SelectTrigger aria-label={tr("用例状态筛选")}>
                    <SelectValue placeholder={tr("全部状态")} />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">{tr("全部状态")}</SelectItem>
                    {counts.map((c) => (
                      <SelectItem value={c.key} key={c.key}>
                        {c.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <span className="help-text">
                  {project
                    ? tr("点击“信号图”切换观察用例；点击用例名称配置发送参数")
                    : tr("选择具体项目后可配置连接并新建用例")}
                </span>
              </div>
              <div className="console-table-scroll">
                <table className="console-table">
                  <thead>
                    <tr>
                      <th>{tr("选择")}</th>
                      <th>{tr("用例 / 项目")}</th>
                      <th>{tr("连接协议")}</th>
                      <th>{tr("状态")}</th>
                      <th>{tr("覆盖信号")}</th>
                      <th>{tr("发送 / 接收")}</th>
                      <th>{tr("操作")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visible
                      .slice(currentCasePage * 30, (currentCasePage + 1) * 30)
                      .map((row) => {
                        const targets = ws.connections.filter((c) =>
                          caseConnectionIds(row.item).includes(c.id),
                        );
                        const c = targets[0];
                        return (
                          <tr
                            key={row.key}
                            className={
                              view === "overview" &&
                              row.key === observedChartKey
                                ? "selected"
                                : undefined
                            }
                          >
                            <td>
                              <input
                                type="checkbox"
                                aria-label={`${tr("选择用例 ")}${row.item.name}`}
                                checked={checked.includes(row.key)}
                                onChange={(e) => {
                                  const next = e.target.checked
                                    ? [...checked, row.key]
                                    : checked.filter((key) => key !== row.key);
                                  setChecked(next);
                                  if (e.target.checked)
                                    setChartCaseKey(row.key);
                                  else if (chartCaseKey === row.key)
                                    setChartCaseKey(next.at(-1) ?? "");
                                  setComparePage(0);
                                }}
                              />
                            </td>
                            <td>
                              <button
                                className="text-button"
                                onClick={() => openCase(row.project, row.item)}
                              >
                                {row.item.name}
                              </button>
                              <small>
                                {row.project.name} {tr("· 列车")}{" "}
                                {trainLabel(
                                  row.item,
                                  template?.variables.trainNumber,
                                )}
                              </small>
                            </td>
                            <td>
                              {ws.connections
                                .filter((c) =>
                                  caseConnectionIds(row.item).includes(c.id),
                                )
                                .map((c) => c.name)
                                .join("、") || tr("地址已删除")}
                              <small>
                                {caseConnectionIds(row.item).length}{" "}
                                {tr("个地址")}
                              </small>
                            </td>
                            <td>
                              <span
                                className={`case-status state-${statusOf(row.run)}`}
                              >
                                {row.plan && !isCaseActive(row.run)
                                  ? tr("已预约")
                                  : tr(caseStatusNames[statusOf(row.run)])}
                              </span>
                              {row.plan && (
                                <small>
                                  {tr("下次")} {scheduleStamp(row.plan.startAt)}
                                </small>
                              )}
                              {row.item.scenario && (
                                <small>
                                  {tr("场景 ·")}{" "}
                                  {row.item.scenario.stages.length} {tr("阶段")}
                                </small>
                              )}
                            </td>
                            <td>
                              {row.item.jsonText !== undefined
                                ? "JSON"
                                : Object.keys(row.item.signals).length}
                              <small>
                                {row.item.intervalMs} ms ·{" "}
                                {row.item.count || tr("持续")} {tr("次")}
                              </small>
                            </td>
                            <td className="mono">
                              {row.run?.tx ?? 0} / {row.run?.rx ?? 0}
                            </td>
                            <td>
                              <div className="row">
                                <Button
                                  variant="outline"
                                  size="sm"
                                  disabled={
                                    !runtime.ready ||
                                    !!row.plan ||
                                    isCaseActive(row.run) ||
                                    !(
                                      row.item.jsonText !== undefined ||
                                      signalReady
                                    )
                                  }
                                  onClick={() =>
                                    void startCase(row.project, row.item)
                                  }
                                >
                                  {row.item.schedule ? (
                                    <>
                                      <CalendarClock size={12} />
                                      {tr("启用定时")}
                                    </>
                                  ) : (
                                    <>
                                      <Play size={12} />
                                      {tr("启动")}
                                    </>
                                  )}
                                </Button>
                                <Button
                                  variant="outline"
                                  size="sm"
                                  disabled={
                                    (!row.plan && !isCaseActive(row.run)) ||
                                    row.run?.status === "stopping"
                                  }
                                  onClick={() => void runtime.stop(row.key)}
                                >
                                  <Square size={12} />
                                  {row.plan
                                    ? isCaseActive(row.run)
                                      ? tr("停止并取消")
                                      : tr("取消定时")
                                    : tr("停止")}
                                </Button>
                                <Button
                                  variant="outline"
                                  size="sm"
                                  aria-label={`查看 ${row.item.name} 信号图`}
                                  onClick={() => {
                                    setChartCaseKey(row.key);
                                    requestAnimationFrame(() =>
                                      document
                                        .querySelector(".case-signal-charts")
                                        ?.scrollIntoView({
                                          behavior: window.matchMedia(
                                            "(prefers-reduced-motion: reduce)",
                                          ).matches
                                            ? "auto"
                                            : "smooth",
                                          block: "start",
                                        }),
                                    );
                                  }}
                                >
                                  <Activity size={12} />
                                  {tr("信号图")}
                                </Button>
                                <Button
                                  variant="outline"
                                  size="sm"
                                  aria-label={`${tr("复制用例 ")}${row.item.name}`}
                                  onClick={() => addCase(row.project, row.item)}
                                >
                                  <Copy size={12} />
                                </Button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                  </tbody>
                </table>
              </div>
              {!visible.length && (
                <div className="console-empty">
                  {scoped.length
                    ? tr("没有匹配的用例，请调整搜索或状态筛选。")
                    : tr(
                        "还没有发送用例。选择项目后，新建用例并挑选需要修改的信号。",
                      )}
                </div>
              )}
              <Pager
                page={currentCasePage}
                total={visible.length}
                change={setCasePage}
              />
            </section>
          )}
          {(view === "cases" || view === "values") && (
            <CaseSignalCharts
              cases={scoped.map((row) => ({
                key: row.key,
                item: row.item,
                run: row.run,
                signals:
                  row.item.jsonText !== undefined
                    ? []
                    : (definitions.get(row.project.templateId) ?? []),
              }))}
              selectedKey={observedChartKey}
              onSelect={(key) => {
                setChartCaseKey(key);
                if (key && !checked.includes(key))
                  setChecked((old) => [...old, key]);
              }}
              connections={ws.connections}
              now={runtime.now}
            />
          )}
          {view === "overview" && (
            <details className="console-diagnostics">
              <summary>
                {tr("统计说明与配置导出")}{" "}
                <span>{tr("统计范围、计数规则")}</span>
              </summary>

              <div className="console-diagnostics-actions">
                <Button variant="outline" onClick={exportWorkspace}>
                  <Download size={14} />
                  {tr("导出配置")}
                </Button>
              </div>
              <p className="help-text">
                {tr(
                  "看板统计当前项目在本次应用会话中各用例最近一次执行的数据；重启用例后，该用例的计数重新开始。通信速率展示最近 60 秒，发送量按网络写入次数统计。",
                )}
              </p>
            </details>
          )}
          {view === "events" && (
            <div
              className={`console-charts console-secondary ${view === "events" ? "events-only" : ""}`}
            >
              <section className="panel console-chart">
                <div className="panel-heading">
                  <h2>{tr("用例发送量 · 前 8")}</h2>
                  <span className="subtle">{tr("网络写入次数")}</span>
                </div>
                {ranked.length ? (
                  <div className="case-ranking">
                    {ranked.map((row) => (
                      <button
                        key={row.key}
                        onClick={() => openCase(row.project, row.item)}
                      >
                        <span>
                          {row.item.name}
                          <small>
                            {row.project.name} {tr("· 列车")}{" "}
                            {trainLabel(
                              row.item,
                              template?.variables.trainNumber,
                            )}
                          </small>
                        </span>
                        <i>
                          <b
                            style={{
                              width: `${(row.run.tx / ranked[0].run.tx) * 100}%`,
                            }}
                          />
                        </i>
                        <strong>{row.run.tx}</strong>
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className="console-empty">
                    {tr("首次发送后展示。点击条目进入用例。")}
                  </div>
                )}
              </section>
              <section className="panel console-chart">
                <div className="panel-heading">
                  <h2>{tr("最近运行事件")}</h2>
                  <span className="subtle">{tr("连接 / 任务 / 错误")}</span>
                </div>
                {recent.length ? (
                  <ol className="case-event-list">
                    {recent.map((e, i) => (
                      <li key={`${e.timestamp}-${i}`}>
                        <time>{stamp(e.timestamp)}</time>
                        <button
                          onClick={() => openCase(e.row.project, e.row.item)}
                        >
                          {e.row.item.name}
                        </button>
                        <span title={e.message}>{e.message || e.kind}</span>
                      </li>
                    ))}
                  </ol>
                ) : (
                  <div className="console-empty">
                    {tr("启动用例后，连接过程和错误原因会显示在这里。")}
                  </div>
                )}
              </section>
            </div>
          )}
          {view === "values" && (
            <section className="panel console-values">
              <div className="panel-heading">
                <h2>{tr("所选用例 · 信号值对照")}</h2>
                <span className="subtle">
                  {tr("已选择")}{" "}
                  {scoped.filter((r) => checked.includes(r.key)).length}{" "}
                  {tr("个用例")}
                </span>
              </div>
              <div className="console-filters">
                <input
                  aria-label={tr("搜索对照信号")}
                  value={compareQuery}
                  onChange={(e) => {
                    setCompareQuery(e.target.value);
                    setComparePage(0);
                  }}
                  placeholder={tr("搜索用例、信号名称或 VID")}
                />
                <span className="help-text">
                  {tr("最近实际值从最后一次 TX 字节解码；无发送时显示 —。")}
                </span>
              </div>
              <div className="console-table-scroll">
                <table className="console-table">
                  <thead>
                    <tr>
                      <th>{tr("用例")}</th>
                      <th>{tr("已选信号")}</th>
                      <th>{tr("默认值")}</th>
                      <th>{tr("保存值")}</th>
                      <th>{tr("最近实际值 / 地址")}</th>
                      <th>{tr("发送时间")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {comparisons
                      .slice(
                        currentComparePage * 30,
                        (currentComparePage + 1) * 30,
                      )
                      .map((row) => (
                        <tr key={`${row.key}/${row.signal.key}`}>
                          <td>
                            <button
                              className="text-button"
                              onClick={() => openCase(row.project, row.item)}
                            >
                              {row.item.name}
                            </button>
                          </td>
                          <td>
                            {row.signal.name}
                            <small>{row.signal.description}</small>
                          </td>
                          <td className="mono">{row.signal.defaultValue}</td>
                          <td className="mono">
                            {generatorLabel(row.item, row.signal.key)}
                          </td>
                          <td className="mono">
                            {row.run?.packet
                              ? row.run.signalIndex.has(row.signal.key)
                                ? actualSignalValue(
                                    row.run.lastBytes,
                                    row.run.packet,
                                    row.run.signalIndex.get(row.signal.key)!,
                                  )
                                : tr("未输出")
                              : "—"}
                            <small>
                              {row.run?.lastTxAt
                                ? targetName(row.run)
                                : tr("尚未发送")}
                            </small>
                          </td>
                          <td>{stamp(row.run?.lastTxAt)}</td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
              {!comparisons.length && (
                <div className="console-empty">
                  {tr(
                    "勾选上方用例后，查看其选中信号的默认值、保存值和实际发送值。",
                  )}
                </div>
              )}
              <Pager
                page={currentComparePage}
                total={comparisons.length}
                change={setComparePage}
              />
            </section>
          )}
        </>
      ) : project && draft ? (
        <>
          <div className="case-detail-heading">
            <Button
              variant="outline"
              onClick={() => {
                setDetail(null);
                setDraft(null);
                setError("");
              }}
            >
              <ArrowLeft size={14} />
              {tr("返回控制台")}
            </Button>
            <div>
              <h2>{savedCase?.name ?? draft.name}</h2>
              <span>
                {project.name} · {template?.name ?? tr("报文已删除")}
              </span>
            </div>
            <span className={`case-status state-${statusOf(run)}`}>
              {plan && !isCaseActive(run)
                ? tr("已预约")
                : tr(caseStatusNames[statusOf(run)])}
            </span>
            {!locked && draft.schedule && (
              <Button
                disabled={!runtime.ready || dirty || !savedCase || !signalReady}
                onClick={() =>
                  savedCase && void startCase(project, savedCase, true)
                }
              >
                <CalendarClock size={14} />
                {tr("启用定时")}
              </Button>
            )}
            {!locked && (
              <Button
                variant={draft.schedule ? "outline" : "default"}
                title={
                  draft.schedule
                    ? tr(
                        "立即执行一次，按次数、场景或手动停止，不使用预约时间。",
                      )
                    : undefined
                }
                disabled={!runtime.ready || dirty || !savedCase || !signalReady}
                onClick={() =>
                  savedCase && void startCase(project, savedCase, false)
                }
              >
                <Play size={13} />
                {draft.schedule ? tr("立即启动") : tr("启动用例")}
              </Button>
            )}
            {(!draft.schedule || locked) && (
              <Button
                variant="outline"
                disabled={!locked || run?.status === "stopping"}
                onClick={() => void runtime.stop(caseKey(project.id, draft.id))}
              >
                <Square size={13} />
                {plan
                  ? isCaseActive(run)
                    ? tr("停止并取消")
                    : tr("取消定时")
                  : tr("停止")}
              </Button>
            )}
          </div>
          <CaseSimulation
            key={draft.id}
            hasKafka={draftHasKafka}
            item={draft}
            onChange={setDraft}
            signals={signals}
            fields={template?.fields ?? []}
            trains={project.trainNumbers ?? []}
            dirty={dirty}
            locked={locked}
            ready={signalReady}
            now={runtime.now}
            onSave={saveCase}
            reserved={plan}
            run={observedRun}
            preview={
              <GenerationPreview
                template={template}
                item={draft}
                signals={signals}
                ready={signalReady}
                kafkaMode={draftKafkaOnly}
                connection={firstKafkaTarget}
              />
            }
          />
          <div className="console-detail-layout">
            <section className="panel case-config">
              <div className="panel-heading">
                <h2>{tr("用例配置")}</h2>
                <span className="subtle">
                  {dirty ? tr("有未保存修改") : tr("已保存")}
                </span>
              </div>
              <fieldset disabled={locked}>
                <div className="console-form-grid">
                  <label>
                    {tr("用例名称")}
                    <Input
                      aria-label={tr("用例名称")}
                      maxLength={120}
                      value={draft.name}
                      onChange={(e) =>
                        setDraft({ ...draft, name: e.target.value })
                      }
                    />
                  </label>
                  <label>
                    {tr("消息类型")}
                    <Select
                      value={draft.jsonText !== undefined ? "json" : "builder"}
                      disabled={locked}
                      onValueChange={(value) =>
                        setDraft({
                          ...draft,
                          jsonText: value === "json" ? "{}" : undefined,
                        })
                      }
                    >
                      <SelectTrigger aria-label={tr("消息类型")}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="builder">
                          {tr("报文结构 / 信号")}
                        </SelectItem>
                        <SelectItem
                          value="json"
                          disabled={!!draft.scenario || !!draft.fleet}
                        >
                          {tr("JSON 消息")}
                        </SelectItem>
                      </SelectContent>
                    </Select>
                  </label>
                  <div className="case-targets">
                    <span>{tr("发送到哪些通信地址（可多选）")}</span>
                    <div className="target-choice-list">
                      {project.connectionIds.map((id) => {
                        const c = ws.connections.find((c) => c.id === id);
                        return (
                          <label key={id}>
                            <input
                              type="checkbox"
                              aria-label={`${tr("发送到 ")}${c?.name ?? id}`}
                              checked={caseConnectionIds(draft).includes(id)}
                              onChange={(e) => {
                                const ids = e.target.checked
                                  ? [...caseConnectionIds(draft), id]
                                  : caseConnectionIds(draft).filter(
                                      (value) => value !== id,
                                    );
                                setDraft({
                                  ...draft,
                                  connectionId: ids[0] ?? "",
                                  connectionIds: ids,
                                });
                              }}
                            />
                            <span>
                              {c?.name ?? tr("地址已删除")}
                              <small>
                                {c
                                  ? `${tr(protocolNames[c.protocol] ?? c.protocol)} · ${connectionaddressSummary(c)}`
                                  : tr("请修复配置")}
                              </small>
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                  <label>
                    {tr("发送间隔（毫秒）")}
                    <Input
                      type="number"
                      aria-label={tr("用例发送间隔")}
                      min="10"
                      max="86400000"
                      value={draft.intervalMs}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          intervalMs: Number(e.target.value),
                        })
                      }
                    />
                  </label>
                  <label>
                    {tr("发送次数（0 为持续）")}
                    <Input
                      type="number"
                      aria-label={tr("用例发送次数")}
                      min="0"
                      value={draft.count}
                      onChange={(e) =>
                        setDraft({ ...draft, count: Number(e.target.value) })
                      }
                    />
                  </label>
                  {draftHasKafka && (
                    <label>
                      {draft.fleet ? tr("Kafka 默认分区") : tr("Kafka 分区")}
                      <Input
                        type="number"
                        min="0"
                        max="2147483647"
                        step="1"
                        value={draft.kafkaPartition ?? ""}
                        placeholder={tr("留空自动分配")}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            kafkaPartition:
                              e.target.value === ""
                                ? undefined
                                : e.target.valueAsNumber,
                          })
                        }
                      />
                    </label>
                  )}
                  {draftHasKafka &&
                    draft.jsonText === undefined &&
                    template && (
                      <>
                        <label>
                          {tr("Kafka 列车号 train_id")}
                          <Input
                            aria-label={tr("Kafka 列车号 train_id")}
                            list="kafka-case-trains"
                            disabled={!!draft.fleet}
                            value={
                              draft.variables?.train_id ??
                              draft.variables?.trainNumber ??
                              draft.trainNumber ??
                              ""
                            }
                            placeholder={
                              draft.fleet
                                ? tr("由上方多列车模拟自动生成（补齐 5 位）")
                                : `${tr("默认 ")}${resolveKafkaTrainId(template, { ...draft, variables: undefined, trainNumber: undefined })}${tr("（数字自动补齐 5 位）")}`
                            }
                            onChange={(e) => {
                              const val = e.target.value;
                              const nextVars = { ...draft.variables };
                              if (val.trim()) nextVars.train_id = val;
                              else delete nextVars.train_id;
                              setDraft({
                                ...draft,
                                variables: Object.keys(nextVars).length
                                  ? nextVars
                                  : undefined,
                              });
                            }}
                          />
                          <small>
                            {draft.fleet
                              ? tr("批量车号会逐车补齐为 5 位写入 train_id。")
                              : `${tr("实际发送 train_id：")}${resolveKafkaTrainId(template, draft)}`}
                          </small>
                        </label>
                        <label>
                          {tr("Kafka 项目标识 p_id")}
                          <Input
                            aria-label={tr("Kafka 项目标识 p_id")}
                            value={draft.variables?.p_id ?? ""}
                            placeholder={`${tr("默认 ")}${firstKafkaTarget?.kafkaProjectId?.trim() || detectTemplateProjectId(template, signals) || tr("自动提取（如 A8S）")}`}
                            onChange={(e) => {
                              const val = e.target.value;
                              const nextVars = { ...draft.variables };
                              if (val.trim()) nextVars.p_id = val;
                              else delete nextVars.p_id;
                              setDraft({
                                ...draft,
                                variables: Object.keys(nextVars).length
                                  ? nextVars
                                  : undefined,
                              });
                            }}
                          />
                          <small>
                            {tr("实际发送 p_id：")}
                            {resolveKafkaProjectId(
                              template,
                              draft,
                              signals,
                              firstKafkaTarget,
                            ) || tr("（未设置）")}
                          </small>
                        </label>
                        <datalist id="kafka-case-trains">
                          {[
                            ...new Set([
                              ...(project.trainNumbers ?? []),
                              template.variables.trainNumber ?? "",
                            ]),
                          ]
                            .filter(Boolean)
                            .map((num) => (
                              <option key={num} value={num} />
                            ))}
                        </datalist>
                      </>
                    )}
                </div>
                {draft.jsonText === undefined && template && (
                  <CaseVariables
                    defaults={template.variables}
                    item={draft}
                    onChange={setDraft}
                    excludeKeys={draftHasKafka ? ["train_id", "p_id"] : []}
                    trainNumbers={[
                      ...(project.trainNumbers ?? []),
                      template.variables.trainNumber ?? "",
                      ...project.cases.map(
                        (c) => c.variables?.trainNumber ?? c.trainNumber ?? "",
                      ),
                    ]}
                  />
                )}
                {draft.jsonText !== undefined && (
                  <div className="json-message-editor">
                    <label>
                      {tr("JSON 消息内容")}
                      <Textarea
                        aria-label={tr("JSON 消息内容")}
                        value={draft.jsonText}
                        spellCheck={false}
                        onChange={(e) => {
                          setDraft({ ...draft, jsonText: e.target.value });
                          setJsonStatus("");
                        }}
                        placeholder={'{ "type": "status", "value": 1 }'}
                      />
                    </label>
                    <div className="row">
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => {
                          try {
                            setDraft({
                              ...draft,
                              jsonText: formatJsonMessage(draft.jsonText!),
                            });
                            setError("");
                          } catch (e) {
                            setError(String(e));
                          }
                        }}
                      >
                        {tr("格式化 JSON")}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => {
                          try {
                            validateJsonMessage(draft.jsonText!);
                            setError("");
                            setJsonStatus(tr("JSON 格式正确"));
                          } catch (e) {
                            setError(String(e));
                            setJsonStatus("");
                          }
                        }}
                      >
                        {tr("校验 JSON")}
                      </Button>
                      <span role="status">{jsonStatus}</span>
                    </div>
                    <p className="help-text">
                      {tr(
                        "以 UTF-8 文本消息发送。支持对象、数组及其他合法 JSON 值；WebSocket 每次发送一条完整消息。",
                      )}
                    </p>
                  </div>
                )}
              </fieldset>
              {draft.jsonText === undefined && (
                <section
                  className="console-values case-signal-selector"
                  aria-label={tr("选择发送信号")}
                >
                  <div className="panel-heading">
                    <div>
                      <h2>{tr("选择发送信号")}</h2>
                      <span className="subtle">
                        {tr("已选")} {Object.keys(draft.signals).length} /{" "}
                        {signals.length.toLocaleString()}
                      </span>
                    </div>
                    <button
                      onClick={() => template && editTemplate(template.id)}
                      disabled={!template}
                    >
                      {tr("查看报文构造")}
                    </button>
                  </div>
                  <p className="case-signal-help">
                    {draftKafkaOnly
                      ? tr(
                          "发送到 Kafka 时直接组装全量表 JSON（含 packKey、signals、time、train_id、p_id）：已选信号发送所填值或逐帧生成值，未选信号全部使用全量表默认值。",
                        )
                      : template?.signalTable ||
                          template?.profile === "pma8t-v08"
                        ? tr(
                            "按项目全量表顺序组装完整载荷，未选信号使用内置点表默认值。修改原始整数，不做工程量换算；共享字节的冲突覆盖会在构造时提示。",
                          )
                        : tr(
                            "选择模板字段作为信号。未选字段保留模板值；长度、校验与动态时间由构造器计算。重复字段的实际值展示首次实例。",
                          )}
                  </p>
                  {signalReady && missingKeys.length > 0 && (
                    <div className="console-error" role="alert">
                      {tr("有")} {missingKeys.length}{" "}
                      {tr("个已选信号在当前模板中不存在。")}
                      <button
                        disabled={locked}
                        onClick={() =>
                          setDraft({
                            ...draft,
                            scenario: remapScenario(
                              draft.scenario,
                              new Map([...signalKeys].map((key) => [key, key])),
                            ),
                            generators: Object.fromEntries(
                              Object.entries(draft.generators ?? {}).filter(
                                ([key]) => signalKeys.has(key),
                              ),
                            ),
                            signals: Object.fromEntries(
                              Object.entries(draft.signals).filter(([key]) =>
                                signalKeys.has(key),
                              ),
                            ),
                          })
                        }
                      >
                        {tr("移除失效信号")}
                      </button>
                    </div>
                  )}
                  <div className="console-filters">
                    <Input
                      aria-label={tr("搜索用例信号")}
                      placeholder={tr("名称、偏移或多个 VID（逗号分隔）")}
                      onPaste={(event) => {
                        const pasted = event.clipboardData.getData("text");
                        if (!/[\r\n\t]/.test(pasted)) return;
                        const input = event.currentTarget;
                        const normalized = pasted
                          .trim()
                          .replace(/[\r\n\t]+/g, ", ");
                        event.preventDefault();
                        setSignalQuery(
                          input.value.slice(0, input.selectionStart ?? 0) +
                            normalized +
                            input.value.slice(
                              input.selectionEnd ?? input.value.length,
                            ),
                        );
                        setSignalPage(0);
                      }}
                      value={signalQuery}
                      onChange={(e) => {
                        setSignalQuery(e.target.value);
                        setSignalPage(0);
                      }}
                    />
                    <Select
                      value={system || "all"}
                      onValueChange={(v) => {
                        setSystem(v === "all" ? "" : v);
                        setSignalPage(0);
                      }}
                    >
                      <SelectTrigger aria-label={tr("用例信号子系统")}>
                        <SelectValue placeholder={tr("全部子系统 / 字段组")} />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">
                          {tr("全部子系统 / 字段组")}
                        </SelectItem>
                        {systems.map((s) => (
                          <SelectItem key={s} value={s}>
                            {s}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Select
                      value={signalKind || "all"}
                      onValueChange={(value) => {
                        setSignalKind(value === "all" ? "" : value);
                        setSignalPage(0);
                      }}
                    >
                      <SelectTrigger aria-label={tr("用例信号类型")}>
                        <SelectValue placeholder={tr("全部信号类型")} />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">
                          {tr("全部信号类型")}
                        </SelectItem>
                        {signalKinds.map((kind) => (
                          <SelectItem key={kind} value={kind}>
                            {kind}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <label className="check-label">
                      <input
                        type="checkbox"
                        checked={selectedOnly}
                        onChange={(e) => {
                          setSelectedOnly(e.target.checked);
                          setSignalPage(0);
                        }}
                      />
                      {tr("仅看已选")}
                    </label>
                    <button
                      disabled={
                        locked ||
                        !Object.keys(draft.signals).length ||
                        !!draft.scenario
                      }
                      title={
                        draft.scenario
                          ? tr("请先移除故障场景，再取消全部选择")
                          : undefined
                      }
                      onClick={() =>
                        setDraft({ ...draft, signals: {}, generators: {} })
                      }
                    >
                      {tr("取消全部选择")}
                    </button>
                  </div>
                  <div className="generator-tools">
                    <div>
                      <strong>{tr("每帧生成信号值")}</strong>
                      <p>
                        {tr(
                          "常量保持固定；随机值和 Rhai 函数在 Rust 后台逐帧生成，未勾选信号继续使用默认值。每用例最多 128 个动态信号。",
                        )}
                      </p>
                    </div>
                    <label>
                      {tr("时间函数 UTC 偏移（分钟）")}
                      <input
                        type="number"
                        min={-1439}
                        max={1439}
                        aria-label={tr("函数时区偏移")}
                        disabled={locked}
                        value={draft.generatorOffsetMinutes ?? 480}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            generatorOffsetMinutes: Number(e.target.value),
                          })
                        }
                      />
                    </label>
                    {!draft.scenario && (
                      <GenerationPreview
                        template={template}
                        item={draft}
                        signals={signals}
                        ready={signalReady}
                        kafkaMode={draftKafkaOnly}
                        connection={firstKafkaTarget}
                      />
                    )}
                  </div>
                  <div className="console-table-scroll">
                    <table className="console-table case-signal-table">
                      <thead>
                        <tr>
                          <th>{tr("选择")}</th>
                          <th>{tr("信号 / 字段")}</th>
                          <th>{tr("类型")}</th>
                          <th>{tr("默认值")}</th>
                          <th>{tr("用例发送值")}</th>
                          <th>{tr("最近实际值")}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredSignals
                          .slice(
                            currentSignalPage * 30,
                            (currentSignalPage + 1) * 30,
                          )
                          .map((signal) => {
                            const selected = Object.hasOwn(
                              draft.signals,
                              signal.key,
                            );
                            return (
                              <tr
                                key={signal.key}
                                className={selected ? "selected" : ""}
                              >
                                <td>
                                  <input
                                    type="checkbox"
                                    disabled={
                                      locked ||
                                      !!draft.scenario?.tracks[signal.key]
                                    }
                                    aria-label={`${tr("选择信号 ")}${signal.name} ${signal.key}`}
                                    checked={selected}
                                    onChange={(e) => {
                                      const values = { ...draft.signals };
                                      if (e.target.checked)
                                        values[signal.key] =
                                          signal.defaultValue;
                                      else delete values[signal.key];
                                      const generators = {
                                        ...draft.generators,
                                      };
                                      if (!e.target.checked)
                                        delete generators[signal.key];
                                      setDraft({
                                        ...draft,
                                        signals: values,
                                        generators,
                                      });
                                    }}
                                  />
                                </td>
                                <td>
                                  {signal.name}
                                  <small>{signal.description}</small>
                                </td>
                                <td className="mono">{signal.kind}</td>
                                <td className="mono">{signal.defaultValue}</td>
                                <td>
                                  {draft.scenario?.tracks[signal.key] ? (
                                    <span className="scenario-signal-value">
                                      {tr("故障场景 ·")}{" "}
                                      {draft.scenario.stages.length}{" "}
                                      {tr("阶段")}
                                      <small>
                                        {draft.scenario.tracks[signal.key].join(
                                          " → ",
                                        )}
                                      </small>
                                    </span>
                                  ) : (
                                    <SignalGeneratorEditor
                                      signal={signal}
                                      disabled={locked || !selected}
                                      value={
                                        selected
                                          ? draft.signals[signal.key]
                                          : signal.defaultValue
                                      }
                                      rule={draft.generators?.[signal.key]}
                                      change={(value, rule) => {
                                        const generators = {
                                          ...draft.generators,
                                        };
                                        if (rule) generators[signal.key] = rule;
                                        else delete generators[signal.key];
                                        setDraft({
                                          ...draft,
                                          signals: {
                                            ...draft.signals,
                                            [signal.key]: value,
                                          },
                                          generators,
                                        });
                                      }}
                                    />
                                  )}
                                </td>
                                <td className="mono">
                                  {signalActual(observedRun, signal)}
                                </td>
                              </tr>
                            );
                          })}
                      </tbody>
                    </table>
                  </div>
                  {!signalReady && (
                    <div className="console-empty">
                      {missingExcel
                        ? tr("请先在项目配置的动态报文中上传 Excel 信号表。")
                        : loadError || tr("正在载入全量信号表…")}
                    </div>
                  )}
                  {signalReady && !filteredSignals.length && (
                    <div className="console-empty">
                      {tr("没有匹配的信号。")}
                    </div>
                  )}
                  <Pager
                    page={currentSignalPage}
                    total={filteredSignals.length}
                    change={setSignalPage}
                  />
                  <p className="case-signal-help">
                    {tr("最近实际值取自")} {stamp(observedRun?.lastTxAt)}{" "}
                    {tr(
                      "的 TX 报文。编辑中的值不会影响正在运行或已发送的数据。",
                    )}
                  </p>
                </section>
              )}
              <div className="row case-save-actions">
                {draft.jsonText === undefined && (
                  <span
                    className={`case-selected-summary${Object.keys(draft.signals).length ? "" : " is-empty"}`}
                  >
                    {tr("已选")}{" "}
                    <strong>{Object.keys(draft.signals).length}</strong>{" "}
                    {tr("个信号")}
                  </span>
                )}
                <Button
                  disabled={locked || !dirty || !signalReady}
                  onClick={saveCase}
                >
                  {tr("保存用例")}
                </Button>
                <Button
                  variant="outline"
                  disabled={locked || !dirty}
                  onClick={() => {
                    if (savedCase) setDraft(structuredClone(savedCase));
                    setError("");
                  }}
                >
                  {tr("放弃修改")}
                </Button>
                <Button
                  variant="outline"
                  className="text-destructive"
                  disabled={locked}
                  onClick={() =>
                    setDeleteTarget({
                      projectId: project.id,
                      caseId: draft.id,
                    })
                  }
                >
                  <Trash2 size={13} />
                  {tr("删除用例")}
                </Button>
              </div>
              <p className="help-text">
                {draft.jsonText !== undefined
                  ? tr(
                      "修改 JSON 后请保存再启动，运行期间配置锁定。每次发送保留填写的 JSON 内容。",
                    )
                  : tr(
                      "未勾选信号始终使用默认值；勾选但未改值也使用默认值。修改后保存，再启动用例。运行期间配置锁定。",
                    )}
              </p>
            </section>
            <section className="panel case-run-summary">
              <div className="panel-heading">
                <h2>{tr("最近一次执行")}</h2>
              </div>
              <dl>
                <div>
                  <dt>{tr("开始 / 结束")}</dt>
                  <dd>
                    {stamp(run?.startedAt)} / {stamp(run?.endedAt)}
                  </dd>
                </div>
                <div>
                  <dt>{tr("网络写入 / 接收")}</dt>
                  <dd>
                    {run?.tx ?? 0} / {run?.rx ?? 0}
                  </dd>
                </div>
                <div>
                  <dt>{tr("发送字节")}</dt>
                  <dd>{bytes(run?.txBytes ?? 0)}</dd>
                </div>
                <div>
                  <dt>{tr("已运行")}</dt>
                  <dd>
                    {run
                      ? Math.max(
                          0,
                          Math.floor(
                            ((run.endedAt ?? runtime.now) - run.startedAt) /
                              1000,
                          ),
                        )
                      : 0}{" "}
                    {tr("秒")}
                  </dd>
                </div>
              </dl>
              {run?.item.fleet ? (
                <p>
                  {tr("本轮模拟列车")} <strong>{trainLabel(run.item)}</strong>
                </p>
              ) : (
                run?.payload?.packet.variables.trainNumber && (
                  <p>
                    {tr("本轮发送列车：")}
                    <strong>{run.payload.packet.variables.trainNumber}</strong>
                  </p>
                )
              )}
              {run?.stopAt && isCaseActive(run) && (
                <p>
                  {tr("自动停止")} {scheduleStamp(run.stopAt)}
                </p>
              )}
              <p role="status">{run?.message ?? tr("尚未运行此用例。")}</p>
              <p className="help-text">
                {run
                  ? run.item.jsonText !== undefined
                    ? `JSON 文本消息；每个地址按 ${run.item.intervalMs} ms 发送 ${run.item.count || tr("持续")} 次。`
                    : `覆盖 ${run.definitions.length} 个信号；每个地址按 ${run.item.intervalMs} ms 发送 ${run.item.count || tr("持续")} 次。`
                  : tr("TCP 服务端会等待客户端接入，再开始发送。")}
              </p>
            </section>
          </div>
          {draft.jsonText !== undefined ? (
            <JsonMessageLog run={observedRun} />
          ) : (
            <>
              <CaseSignalCharts
                cases={[
                  {
                    key: caseKey(project.id, draft.id),
                    item: savedCase ?? draft,
                    run,
                    signals,
                  },
                ]}
                selectedKey={caseKey(project.id, draft.id)}
                onSelect={() => {}}
                connections={ws.connections}
                now={runtime.now}
                addressId={targetId}
                onAddressChange={setTargetId}
              />
              {(draftHasKafka ||
                observedRun?.connection.protocol === "kafka") && (
                <JsonMessageLog run={observedRun} />
              )}
            </>
          )}
          {run?.targets && (
            <section className="panel endpoint-runs">
              <div className="panel-heading">
                <h2>
                  {run.item.fleet
                    ? tr("各列车与地址执行情况")
                    : tr("各地址执行情况")}
                </h2>
                <Select
                  value={targetId || "default"}
                  onValueChange={(v) => setTargetId(v === "default" ? "" : v)}
                >
                  <SelectTrigger aria-label={tr("查看哪个地址的实际信号值")}>
                    <SelectValue placeholder={tr("默认地址")} />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="default">{tr("默认地址")}</SelectItem>
                    {run.targets.map((t) => (
                      <SelectItem key={t.id} value={targetKey(t)}>
                        {targetName(t)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="console-table-scroll">
                <table className="console-table">
                  <thead>
                    <tr>
                      <th>{tr("通信地址")}</th>
                      <th>{tr("状态")}</th>
                      <th>{tr("发送次数")}</th>
                      <th>{tr("最近发送")}</th>
                      <th>{tr("说明")}</th>
                      {run.item.fleet && <th>{tr("操作")}</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {run.targets.map((t) => (
                      <tr key={t.id}>
                        <td>
                          <button
                            className="text-button"
                            onClick={() => setTargetId(targetKey(t))}
                          >
                            {targetName(t)}
                          </button>
                          <button
                            className="icon-btn"
                            aria-label={`设置 ${t.connection.name}`}
                            onClick={() => editConnection(t.connection.id)}
                          >
                            <Settings2 size={13} />
                          </button>
                        </td>
                        <td>{tr(caseStatusNames[t.status])}</td>
                        <td>{t.tx}</td>
                        <td>{stamp(t.lastTxAt)}</td>
                        <td>
                          {t.notBefore &&
                          t.notBefore > runtime.now &&
                          isCaseActive(t)
                            ? tr("等待至 ") + stamp(t.notBefore)
                            : t.message}
                        </td>
                        {t.fleetTrain && (
                          <td>
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={
                                !run.targets?.some(
                                  (child) =>
                                    child.fleetTrain === t.fleetTrain &&
                                    isCaseActive(child),
                                )
                              }
                              onClick={() =>
                                void runtime.stopTrain(run.key, t.fleetTrain!)
                              }
                            >
                              {tr("停止")} {t.fleetTrain}
                            </Button>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
          {draft.jsonText === undefined &&
          observedRun?.lastBytes.length &&
          observedRun.payload?.mode !== "kafka-signals" ? (
            <details className="panel case-frame">
              <summary>
                {tr("最近实际报文（封装前） ·")}{" "}
                {observedRun.lastBytes.length.toLocaleString()} B ·{" "}
                {stamp(observedRun.lastTxAt)}
              </summary>
              <p className="help-text">
                {tr(
                  "显示封装前报文的前 512 字节；Base64 网络内容见通信日志，信号值按此原始报文解码。",
                )}
              </p>
              <pre>
                {observedRun.lastBytes
                  .slice(0, 512)
                  .map((b) => b.toString(16).padStart(2, "0").toUpperCase())
                  .join(" ")}
              </pre>
            </details>
          ) : null}
          <div className="console-charts">
            <section className="panel console-chart">
              <TrafficRateChart
                samples={trafficSamples(
                  run?.traffic,
                  Math.floor(runtime.now / 1000),
                )}
              />
            </section>
            <section className="panel console-chart">
              <div className="panel-heading">
                <h2>{tr("执行事件 · 最近 20 条")}</h2>
              </div>
              <ol className="case-detail-events">
                {[
                  ...(run?.events ?? []),
                  ...runtime.scheduleEvents.filter(
                    (e) => e.key === caseKey(project.id, draft.id),
                  ),
                ]
                  .sort((a, b) => b.timestamp - a.timestamp)
                  .slice(0, 20)
                  .map((event, i) => (
                    <li key={i}>
                      <time>{stamp(event.timestamp)}</time>
                      <code>{event.kind}</code>
                      <span>
                        {event.message ||
                          ("peer" in event && event.peer) ||
                          tr("数据收发")}
                      </span>
                    </li>
                  ))}
              </ol>
              {!run?.events.length && (
                <div className="console-empty">{tr("尚无执行事件。")}</div>
              )}
            </section>
          </div>
        </>
      ) : (
        <div className="console-empty">
          {tr("用例已不存在。")}
          <button onClick={() => setDetail(null)}>{tr("返回控制台")}</button>
        </div>
      )}
      <p className="console-footnote">
        {tr(
          "配置自动保存；运行状态、最近 TX 与图表只保留在本次应用会话。多个目标绑定同一固定本地端口时需依次运行，TCP 服务端默认向全部已接入客户端发送。",
        )}
      </p>
    </div>
  );
}

function Pager({
  page,
  total,
  change,
}: {
  page: number;
  total: number;
  change: (page: number) => void;
}) {
  const last = Math.max(0, Math.ceil(total / 30) - 1);
  return (
    <div className="console-pager">
      <span>
        {tr("共")} {total.toLocaleString()} {tr("条 · 第")} {page + 1} /{" "}
        {last + 1} {tr("页")}
      </span>
      <Button
        variant="outline"
        size="sm"
        disabled={page === 0}
        onClick={() => change(page - 1)}
      >
        {tr("上一页")}
      </Button>
      <Button
        variant="outline"
        size="sm"
        disabled={page === last}
        onClick={() => change(page + 1)}
      >
        {tr("下一页")}
      </Button>
    </div>
  );
}
