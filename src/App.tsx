import { translate as tr, locale, useLanguage } from "./language";
import { loadKafkaPassword } from "./kafkaCredentials";
import { useRecordingOptions } from "./RecordingOptions";
import AppUpdates from "./AppUpdates";
import FieldValueEditor from "./FieldValueEditor";
import { fieldValuePatch } from "./fieldVariables";
import EncodingTools from "./EncodingTools";
import NifiDecoder from "./NifiPacketInspector";
import { PacketByteChart } from "./WorkbenchCharts";
import SignalTableImport from "./SignalTableImport";
import SignalByteMap from "./SignalByteMap";
import { usePointCatalog } from "./usePointCatalog";
import { applyPointTable, removePointSignals } from "./pointImport";
import {
  bundlePointTables,
  hydratePointTables,
  putPointTables,
} from "./pointTables";
import { Plug, PlugZap, LoaderCircle as McpSpinner } from "lucide-react";
import ThemeControl from "./ThemeControl";
import { useSendHistory } from "./useSendHistory";
import SendHistoryPanel from "./SendHistoryPanel";
import { originalHistoryBytes } from "./sendHistory";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import {
  Search,
  Activity,
  Braces,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Copy,
  Download,
  FileCode2,
  FolderOpen,
  GitCompareArrows,
  Layers,
  ListChecks,
  Network,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Radio,
  RotateCcw,
  Settings2,
  Square,
  Terminal,
  Trash2,
  Upload,
  X,
  Zap,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  defaultDateTime,
  field,
  hex,
  kinds,
  loadWorkspace,
  migratePma8tTemplate,
  millisEncodings,
  uid,
  validateTemplate,
  validateWorkspace,
  templateMode,
} from "./types";
import type {
  DateTimeConfig,
  Field,
  Packet,
  Payload,
  Template,
  Workspace,
} from "./types";
import { DateTimeOffsetInput, FieldRange } from "./PacketControls";
import {
  copyField,
  fieldLevels,
  fieldSpans,
  MAX_FIELD_DEPTH,
  paintBytes,
  replaceFields,
} from "./packetEditor";

import Pma8tSignalEditor from "./Pma8tSignalEditor";
import { conductorColor, conductorTint } from "./conductor";
import ProjectConsole from "./ProjectConsole";
import SignalTableDiffPanel from "./SignalTableDiffPanel";
import { caseConnectionIds, caseSignals } from "./projectModel";
import type { Project } from "./projectModel";
import { isSuiteActive } from "./testSuite";
import { useTestSuiteRuntime } from "./useTestSuiteRuntime";
import ProjectPicker from "./ProjectPicker";
import ProjectSettings from "./ProjectSettings";
import {
  createProjectWorkspace,
  deleteProjectWorkspace,
  isolateProjectOwnership,
  projectReadiness,
  projectTemplateName,
} from "./projectWorkflow";
import { useSceneTransition } from "./useSceneTransition";
import {
  decodeWorkspaceSnapshot,
  encodeWorkspaceSnapshot,
} from "./workspaceFile";
import type { WorkspaceFile } from "./workspaceFile";
import { sceneIntent } from "./sceneMotion";
import { isCaseActive, useCaseRuntime } from "./useCaseRuntime";

const TestSuitePanel = lazy(() => import("./TestSuitePanel"));

const pages = {
  nifi: {
    icon: Search,
    get label() {
      return tr("NiFi 原始包解析");
    },
    get description() {
      return tr(
        "结合项目全量表，批量查询 PCAP、ZIP 或原始文件中的 VID、报文时间和十六进制位置。",
      );
    },
  },
  diff: {
    icon: GitCompareArrows,
    get label() {
      return tr("全量表对比");
    },
    get description() {
      return tr(
        "对比两个版本的 Excel 全量表或当前项目点表，识别偏移、类型、默认值变更与受影响用例。",
      );
    },
  },
  suites: {
    icon: ListChecks,
    get label() {
      return tr("测试套件");
    },
    get description() {
      return tr(
        "串行或并行编排多个发送用例，自动按步骤执行回归并导出测试报告。",
      );
    },
  },
  tools: {
    icon: Braces,
    get label() {
      return tr("编码与进制");
    },
    get description() {
      return tr("Base64 编码解码与 2～16 进制整数转换，本地处理，无需连接。");
    },
  },
  project: {
    icon: Settings2,
    get label() {
      return tr("项目概况");
    },
    get description() {
      return tr("管理当前项目，按顺序配置通信地址与动态报文。");
    },
  },
  connections: {
    icon: Network,
    get label() {
      return tr("通信地址");
    },
    get description() {
      return tr("配置一个或多个通信目标，发送时可同时选择多个地址。");
    },
  },
  review: {
    icon: Check,
    get label() {
      return tr("完成检查");
    },
    get description() {
      return tr("检查项目配置与报文构造，准备进入发送控制台。");
    },
  },
  cases: {
    icon: Layers,
    get label() {
      return tr("发送用例");
    },
    get description() {
      return tr("在用例中设置车号批次、定时任务和故障场景。");
    },
  },
  values: {
    icon: Radio,
    get label() {
      return tr("信号对照");
    },
    get description() {
      return tr("选择用例，比较默认值、配置值和实际发送的信号值。");
    },
  },
  events: {
    icon: Terminal,
    get label() {
      return tr("运行事件");
    },
    get description() {
      return tr("查看各通信地址的连接、任务与错误事件。");
    },
  },
  console: {
    icon: Activity,
    get label() {
      return tr("项目控制台");
    },
    get description() {
      return tr("选择用例和地址，查看实际信号值与曲线，跟踪发送状态。");
    },
  },
  workbench: {
    icon: Terminal,
    get label() {
      return tr("动态报文");
    },
    get description() {
      return tr("配置字段、动态时间、变量、长度与校验，预览发送的字节结构。");
    },
  },
  templates: {
    icon: Layers,
    get label() {
      return tr("报文模板");
    },
    get description() {
      return tr("管理可复用的协议结构。");
    },
  },
  history: {
    icon: RotateCcw,
    get label() {
      return tr("发送历史");
    },
    get description() {
      return tr("查看最近 50 次用例发送内容与报文配置。");
    },
  },
};
const native = isTauri();
const loaded = loadWorkspace();
const time = (n: number) =>
  new Date(n).toLocaleTimeString(locale(), { hour12: false }) +
  "." +
  String(n % 1000).padStart(3, "0");
function Label({
  name,
  children,
  hint,
}: {
  name: string;
  children: ReactNode;
  hint?: string;
}) {
  return (
    <label className="form-label">
      <span>{name}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  );
}
function Num({
  value,
  onChange,
  min = 0,
  max,
}: {
  value: number;
  onChange: (n: number) => void;
  min?: number;
  max?: number;
}) {
  return (
    <Input
      type="number"
      min={min}
      max={max}
      value={value}
      onChange={(e) => onChange(Number(e.target.value))}
    />
  );
}
function JsonEditor({
  value,
  onApply,
  label,
}: {
  value: unknown;
  onApply: (v: unknown) => void;
  label: string;
}) {
  const [draft, setDraft] = useState(JSON.stringify(value, null, 2));
  const [error, setError] = useState("");
  return (
    <div className="json-editor">
      <Textarea
        aria-label={tr(label)}
        spellCheck={false}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
      />
      <div className="row">
        <small className="error-text">{error}</small>
        <Button
          onClick={() => {
            try {
              onApply(JSON.parse(draft));
              setError("");
            } catch (e) {
              setError(String(e));
            }
          }}
        >
          {tr("应用 JSON")}
        </Button>
      </div>
    </div>
  );
}
type McpInfo = {
  enabled: boolean;
  workspaceFile: string;
  configExample: unknown;
};

export default function App() {
  useLanguage();
  const [updateTarget, setUpdateTarget] = useState<HTMLDivElement | null>(null);
  const [sidebarExpanded, setSidebarExpanded] = useState(() => {
    try {
      return localStorage.getItem("sendp.sidebar.v1") !== "collapsed";
    } catch {
      return true;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(
        "sendp.sidebar.v1",
        sidebarExpanded ? "expanded" : "collapsed",
      );
    } catch {
      // The control remains usable when preference storage is unavailable.
    }
  }, [sidebarExpanded]);
  const [ws, setWs] = useState<Workspace>(() =>
    isolateProjectOwnership({
      ...loaded.workspace,
      projects: loaded.workspace.projects ?? [],
    }),
  );
  const workspaceRef = useRef(ws);
  workspaceRef.current = ws;
  const projectEpoch = useRef(0);
  const recording = useRecordingOptions();
  const sendHistory = useSendHistory();
  const runtime = useCaseRuntime((event, run) => {
    if (
      !workspaceRef.current.projects?.some(
        (p) => p.id === run.key.split("/")[0],
      )
    )
      return;
    const structured =
      !!event.spans ||
      run.payload?.mode === "json" ||
      run.payload?.mode === "kafka-signals";
    if (!recording.options.enabled) return;
    sendHistory.record(
      {
        id: structured ? run.id : `${run.id}:reply`,
        projectId: run.key.split("/")[0],
        connectionId: run.connection.id,
        connection: run.connection.name,
        source: structured ? "case" : "reply",
        caseName: run.item.name,
        trainNumber: run.payload?.packet.variables.trainNumber,
        transmitFormat: run.connection.transmitFormat,
        profile:
          run.payload?.mode === "json" ? undefined : run.template.profile,
        pmaHeaderRevision:
          run.payload?.mode === "json"
            ? undefined
            : run.template.pmaHeaderRevision,
        signalTable:
          run.payload?.mode === "json" ? undefined : run.template.signalTable,
        payload: structured ? run.payload : undefined,
      },
      event,
    );
  });
  const suiteRuntime = useTestSuiteRuntime(runtime);
  const caseConnections = new Set(
    Object.values(runtime.runs)
      .filter(isCaseActive)
      .flatMap((run) =>
        (run.targets ?? [run])
          .filter(isCaseActive)
          .map((target) => target.connection.id),
      ),
  );
  for (const plan of Object.values(runtime.schedules)) {
    for (const id of plan.connectionIds) caseConnections.add(id);
  }
  for (const suiteRun of Object.values(suiteRuntime.runs)) {
    if (!isSuiteActive(suiteRun)) continue;
    const suiteProject = ws.projects?.find((p) => p.id === suiteRun.projectId);
    const suiteDef = suiteProject?.suites?.find(
      (s) => s.id === suiteRun.suiteId,
    );
    if (!suiteProject || !suiteDef) continue;
    for (const step of suiteDef.steps) {
      if (!step.enabled) continue;
      const item = suiteProject.cases.find((c) => c.id === step.caseId);
      if (item) {
        for (const id of caseConnectionIds(item)) caseConnections.add(id);
      }
    }
  }
  const hasTasks =
    Object.values(runtime.runs).some(isCaseActive) ||
    Object.keys(runtime.schedules).length > 0 ||
    Object.values(suiteRuntime.runs).some(isSuiteActive);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const activeProject = ws.projects?.find((p) => p.id === activeProjectId);
  const [page, setPageState] = useState<keyof typeof pages>("project");
  const [configurationError, setConfigurationError] = useState("");
  const [checkingProject, setCheckingProject] = useState(false);
  const { scene, transition } = useSceneTransition();
  const configurationPages = [
    "project",
    "connections",
    "workbench",
    "review",
    "templates",
  ];
  const [toolsArea, setToolsArea] = useState<"configuration" | "sending">(
    "configuration",
  );
  const isSharedToolPage = (p: keyof typeof pages) =>
    p === "tools" || p === "nifi" || p === "diff";
  const area = isSharedToolPage(page)
    ? toolsArea
    : configurationPages.includes(page)
      ? "configuration"
      : "sending";
  function setPage(next: keyof typeof pages, preserveMode = false) {
    ++projectEpoch.current;
    transition(
      () => {
        if (isSharedToolPage(next)) setToolsArea(area);
        setPageState(next);
        if (next === "workbench" && !preserveMode) setMode("builder");
      },
      sceneIntent(
        { area: activeProject ? area : "picker", page },
        {
          area: isSharedToolPage(next)
            ? area
            : configurationPages.includes(next)
              ? "configuration"
              : "sending",
          page: next,
        },
      ),
    );
  }
  const lockedConnections = caseConnections;
  const [selected, setSelected] = useState(
    ws.templates.find((template) => template.id === ws.activeTemplate)
      ?.fields[0]?.id || "",
  );
  const [fieldScope, setFieldScope] = useState<{
    template: string;
    path: string[];
  }>({ template: "", path: [] });
  const [packet, setPacket] = useState<Packet | null>(null);
  const [previewError, setPreviewError] = useState("");
  const [fieldLengths, setFieldLengths] = useState<
    Record<string, { length?: number; error?: string }>
  >({});
  const [notice, setNotice] = useState(loaded.warning);
  const [, refreshCredentials] = useState(0);
  useEffect(() => {
    let active = true;
    Promise.all(
      ws.connections
        .filter(
          (c) =>
            c.protocol === "kafka" &&
            c.kafkaSecurityProtocol === "SASL_PLAINTEXT",
        )
        .map(loadKafkaPassword),
    )
      .then(() => {
        if (active) refreshCredentials((v) => v + 1);
      })
      .catch((e) => {
        if (active) setNotice(tr("读取 Kafka 凭据失败：") + String(e));
      });
    return () => {
      active = false;
    };
  }, [ws.connections]);
  const [projectNotice, setProjectNotice] = useState("");
  const [modal, setModal] = useState<"help" | null>(null);
  const [mcpBusy, setMcpBusy] = useState(false);
  const [mcpError, setMcpError] = useState("");
  const [mcpInfo, setMcpInfo] = useState<McpInfo | null>(null);
  async function toggleMcp() {
    if (!mcpInfo || mcpBusy) return;
    setMcpBusy(true);
    setMcpError("");
    try {
      setMcpInfo(
        await invoke<McpInfo>("set_mcp_enabled", { enabled: !mcpInfo.enabled }),
      );
    } catch (error) {
      setMcpError(tr("保存 MCP 设置失败：") + String(error));
      setNotice(tr("保存 MCP 设置失败：") + String(error));
    } finally {
      setMcpBusy(false);
    }
  }
  const [mode, setMode] = useState("builder");
  const [raw, setRaw] = useState("Hello, SendP");
  const [encoding, setEncoding] = useState("utf-8");
  const [escape, setEscape] = useState(false);
  const [suffix, setSuffix] = useState("");
  const [sequence, setSequence] = useState(0);
  const [dragging, setDragging] = useState("");
  const [saveBlocked, setSaveBlocked] = useState(!!loaded.warning);
  const importInput = useRef<HTMLInputElement>(null);
  const rawInput = useRef<HTMLInputElement>(null);
  const fieldInput = useRef<HTMLInputElement>(null);
  const t = ws.templates.find((x) => x.id === ws.activeTemplate)!;
  const catalog = usePointCatalog(t);
  const levels = fieldLevels(
    t.fields,
    fieldScope.template === t.id ? fieldScope.path : [],
  );
  const path = levels.slice(1).map((level) => level.id);
  const siblings = levels.at(-1)!.fields;
  const activeField = siblings.find((f) => f.id === selected);
  const conductor = conductorColor(activeField?.id);
  const conductorWash = conductorTint(conductor);
  const dateTimeConfig = activeField?.datetime ?? defaultDateTime;
  const fieldIndex = activeField ? siblings.indexOf(activeField) : -1;
  const spans = fieldSpans(packet?.spans ?? [], path);
  const spanById = new Map(spans.map((span) => [span.id, span]));
  const activeSpan = activeField && spanById.get(activeField.id);
  const bytePaths = useMemo(
    () =>
      packet
        ? paintBytes(packet.spans, Math.min(4096, packet.bytes.length))
        : [],
    [packet],
  );
  const selectScope = (next: string[], selection = "") => {
    setFieldScope({ template: t.id, path: next });
    setSelected(selection);
  };
  const payload: Payload = {
    mode,
    value: raw,
    encoding,
    escape,
    suffix,
    packet: { fields: t.fields, variables: t.variables, sequence },
  };
  const updateTemplate = (patch: Partial<Template>) =>
    setWs((w) => ({
      ...w,
      templates: w.templates.map((x) =>
        x.id === t.id ? { ...x, ...patch } : x,
      ),
      projects: w.projects?.map((p) =>
        p.templateId === t.id ? { ...p, configured: false } : p,
      ),
    }));
  const editFields = (edit: (fields: Field[]) => Field[]) =>
    setWs((w) => ({
      ...w,
      templates: w.templates.map((template) =>
        template.id === t.id
          ? { ...template, fields: replaceFields(template.fields, path, edit) }
          : template,
      ),
      projects: w.projects?.map((p) =>
        p.templateId === t.id ? { ...p, configured: false } : p,
      ),
    }));
  const updateField = (patch: Partial<Field>, id = selected) =>
    editFields((fields) =>
      fields.map((f) => (f.id === id ? { ...f, ...patch } : f)),
    );
  useEffect(() => {
    if (t.profile === "pma8t-v08") {
      setSuffix("");
    }
  }, [t.id, t.profile]);
  useEffect(() => {
    if (!saveBlocked) {
      try {
        localStorage.setItem("sendp.workspace.v1", JSON.stringify(ws));
      } catch {
        setNotice(tr("本地存储空间不足，请导出工作区保存。"));
      }
    }
  }, [ws, saveBlocked]);
  const hasTasksRef = useRef(hasTasks);
  hasTasksRef.current = hasTasks;
  const diskStampRef = useRef<string | null>(null);
  const diskReadyRef = useRef(false);
  const diskWritingRef = useRef(false);
  const diskWriteChainRef = useRef<Promise<void>>(Promise.resolve());
  const persistWorkspaceFile = () => {
    if (!native || saveBlocked || !diskReadyRef.current)
      return diskWriteChainRef.current;
    diskWriteChainRef.current = diskWriteChainRef.current.then(async () => {
      if (!native || saveBlocked || !diskReadyRef.current) return;
      diskWritingRef.current = true;
      try {
        const content = await encodeWorkspaceSnapshot(workspaceRef.current);
        const stamp = await invoke<string>("workspace_write", {
          content,
          expectedStamp: diskStampRef.current,
        });
        diskStampRef.current = stamp;
      } catch (error) {
        if (!String(error).includes("WORKSPACE_CONFLICT"))
          setNotice(tr("工作区文件保存失败：") + String(error));
      } finally {
        diskWritingRef.current = false;
      }
    });
    return diskWriteChainRef.current;
  };
  useEffect(() => {
    if (!native) return;
    let cancelled = false;
    (async () => {
      try {
        const file = await invoke<WorkspaceFile | null>("workspace_read");
        if (cancelled) return;
        if (file) {
          let decoded;
          try {
            decoded = await decodeWorkspaceSnapshot(file.content);
          } catch (error) {
            if (cancelled) return;
            diskStampRef.current = file.stamp;
            diskReadyRef.current = true;
            setNotice(
              tr("工作区文件无法加载，已保留本地配置：") + String(error),
            );
            return;
          }
          if (cancelled) return;
          diskStampRef.current = file.stamp;
          diskReadyRef.current = true;
          setSaveBlocked(false);
          setWs(
            isolateProjectOwnership({
              ...decoded,
              projects: decoded.projects ?? [],
            }),
          );
        } else {
          diskReadyRef.current = true;
          await persistWorkspaceFile();
        }
      } catch (error) {
        if (cancelled) return;
        diskReadyRef.current = true;
        setNotice(tr("工作区文件同步失败：") + String(error));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);
  useEffect(() => {
    if (!native || saveBlocked || !diskReadyRef.current) return;
    const timer = window.setTimeout(() => {
      void persistWorkspaceFile();
    }, 250);
    return () => window.clearTimeout(timer);
  }, [ws, saveBlocked]);
  useEffect(() => {
    if (!native) return;
    let cancelled = false;
    let busy = false;
    const timer = window.setInterval(async () => {
      if (cancelled || busy || !diskReadyRef.current || diskWritingRef.current)
        return;
      busy = true;
      try {
        const stamp = await invoke<string | null>("workspace_stamp");
        if (cancelled || !stamp || stamp === diskStampRef.current) return;
        if (diskWritingRef.current || hasTasksRef.current) return;
        await diskWriteChainRef.current;
        if (cancelled || diskWritingRef.current || hasTasksRef.current) return;
        const file = await invoke<WorkspaceFile | null>("workspace_read");
        if (cancelled || !file || file.stamp === diskStampRef.current) return;
        const decoded = await decodeWorkspaceSnapshot(file.content);
        if (cancelled || hasTasksRef.current) return;
        diskStampRef.current = file.stamp;
        setSaveBlocked(false);
        setWs(
          isolateProjectOwnership({
            ...decoded,
            projects: decoded.projects ?? [],
          }),
        );
        setNotice(tr("已同步 MCP / AI 更新的工作区"));
      } catch (error) {
        if (!cancelled) setNotice(tr("同步工作区文件失败：") + String(error));
      } finally {
        busy = false;
      }
    }, 1500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);
  useEffect(() => {
    setPacket(null);
    setFieldLengths({});
    setPreviewError("");
  }, [t, mode, raw, suffix, encoding, escape]);
  useEffect(() => {
    if (!native) {
      setPreviewError(tr("请通过 Tauri 桌面端预览与发送报文"));
      return;
    }
    let stale = false;
    const timer = window.setTimeout(async () => {
      let request = payload.packet;
      try {
        const next = await invoke<number>("next_sequence");
        const previewPayload = {
          ...payload,
          packet: { ...payload.packet, sequence: next },
        };
        request = previewPayload.packet;
        const p =
          mode === "builder"
            ? await invoke<Packet>("build_packet", {
                request: previewPayload.packet,
                suffix,
              })
            : await invoke<number[]>("preview_payload", {
                payload: previewPayload,
                sequence: next,
              }).then((bytes) => ({ bytes, hex: hex(bytes), spans: [] }));
        if (!stale) {
          setPacket(p);
          setPreviewError("");
        }
      } catch (e) {
        if (!stale) {
          setPacket(null);
          setPreviewError(String(e));
        }
        if (mode === "builder" && !stale) {
          try {
            const rows = await invoke<
              { id: string; length?: number; error?: string }[]
            >("preview_field_lengths", { request });
            if (!stale)
              setFieldLengths(
                Object.fromEntries(rows.map((row) => [row.id, row])),
              );
          } catch {
            /* The original build error remains visible. */
          }
        }
      }
    }, 180);
    return () => {
      stale = true;
      window.clearTimeout(timer);
    };
  }, [t, mode, raw, suffix, encoding, escape, sequence]);
  useEffect(() => {
    if (!modal) return;
    const previous = document.activeElement as HTMLElement | null;
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    const controls = () =>
      Array.from(
        dialog?.querySelectorAll<HTMLElement>(
          "button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary",
        ) || [],
      );
    controls()[0]?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setModal(null);
      if (e.key === "Tab") {
        const list = controls();
        const first = list[0];
        const last = list[list.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last?.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first?.focus();
        }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      previous?.focus();
    };
  }, [modal]);
  useEffect(() => {
    if (!native) return;
    let active = true;
    setMcpError("");
    invoke<McpInfo>("mcp_server_info")
      .then((info) => {
        if (active) setMcpInfo(info);
      })
      .catch((error) => {
        if (active) setMcpInfo(null);
        setMcpError(tr("读取 MCP 服务信息失败：") + String(error));
      });
    return () => {
      active = false;
    };
  }, []);
  async function action(fn: () => Promise<unknown>) {
    try {
      await fn();
    } catch (e) {
      setNotice(String(e));
    }
  }
  function moveField(delta: number) {
    const next = fieldIndex + delta;
    if (fieldIndex < 0 || next < 0 || next >= siblings.length) return;
    editFields((siblings) => {
      const fields = [...siblings];
      [fields[fieldIndex], fields[next]] = [fields[next], fields[fieldIndex]];
      return fields;
    });
  }
  async function exportData(name: string, data: unknown) {
    await action(async () => {
      const content = JSON.stringify(await bundlePointTables(data), null, 2);
      if (native) {
        const path = await invoke<string | null>("export_document", {
          name,
          content,
        });
        if (path) setNotice(`${tr("已保存：")}${path}`);
      } else {
        const url = URL.createObjectURL(
          new Blob([content], { type: "application/json" }),
        );
        const a = document.createElement("a");
        a.href = url;
        a.download = name;
        a.click();
        URL.revokeObjectURL(url);
      }
    });
  }
  async function readFile(file: File, apply: (value: string) => void) {
    if (file.size > 1024 * 1024) {
      setNotice(tr("文件大小不能超过 1 MiB"));
      return;
    }
    const bytes = Array.from(new Uint8Array(await file.arrayBuffer()));
    apply(hex(bytes));
  }
  async function importData(file: File) {
    await action(async () => {
      if (file.size > 64 * 1024 * 1024)
        throw new Error(tr("导入文件不能超过 64 MiB"));
      let v: unknown = JSON.parse(await file.text());
      if (typeof v === "object" && v && "version" in v) {
        validateWorkspace(v);
        if (hasTasks)
          throw new Error(tr("请先停止运行中的用例并取消定时，再导入工作区。"));
        v = await hydratePointTables(v);
        validateWorkspace(v);
        ++projectEpoch.current;
        setWs(
          isolateProjectOwnership({
            ...v,
            projects: v.projects ?? [],
            templates: v.templates.map(migratePma8tTemplate),
          }),
        );
        setActiveProjectId(null);
        setFieldScope({ template: "", path: [] });
        const importedWorkspace = v;
        setSelected(
          importedWorkspace.templates.find(
            (template) => template.id === importedWorkspace.activeTemplate,
          )?.fields[0]?.id || "",
        );
      } else {
        validateTemplate(v);
        if (ws.templates.length >= 100)
          throw new Error(tr("报文构造已达到 100 个上限。"));
        v = await hydratePointTables(v);
        validateTemplate(v);
        const imported = { ...migratePma8tTemplate(v), id: uid() };
        setWs((w) => ({
          ...w,
          templates: [...w.templates, imported],
          activeTemplate: imported.id,
          projects: w.projects?.map((p) =>
            p.id === activeProjectId
              ? { ...p, templateId: imported.id, configured: false }
              : p,
          ),
        }));
        setSelected(imported.fields[0]?.id || "");
      }
      setSaveBlocked(false);
      setNotice(tr("导入成功"));
    });
  }
  function selectProject(project: Project) {
    setProjectNotice("");
    ++projectEpoch.current;
    transition(
      () => {
        setActiveProjectId(project.id);
        setConfigurationError("");
        if (!saveBlocked) setNotice("");
        setWs((old) => ({
          ...old,
          activeTemplate: project.templateId,
          activeConnection: project.connectionIds[0] ?? old.activeConnection,
        }));
        setSelected(
          ws.templates.find((t) => t.id === project.templateId)?.fields[0]
            ?.id ?? "",
        );
        setFieldScope({ template: "", path: [] });
        setMode("builder");
        setPageState(
          project.configured && !projectReadiness(ws, project).issues.length
            ? "console"
            : "project",
        );
      },
      { kind: "project", direction: 1 },
    );
  }
  function createProject(
    name: string,
    templateId: string,
    sourceProjectId?: string,
  ) {
    setProjectNotice("");
    try {
      const next = createProjectWorkspace(
        ws,
        name,
        templateId,
        sourceProjectId,
      );
      ++projectEpoch.current;
      transition(
        () => {
          setWs(next.workspace);
          setActiveProjectId(next.project.id);
          setSelected(
            next.workspace.templates.find(
              (template) => template.id === next.project.templateId,
            )?.fields[0]?.id ?? "",
          );
          setPageState("project");
          setConfigurationError("");
          if (!saveBlocked) setNotice("");
          setFieldScope({ template: "", path: [] });
        },
        { kind: "project", direction: 1 },
      );
    } catch (error) {
      setNotice(String(error));
    }
  }
  function leaveProject() {
    ++projectEpoch.current;
    transition(() => setActiveProjectId(null), {
      kind: "project",
      direction: -1,
    });
  }
  function isDeleteLocked(project: Project) {
    return (
      Object.keys(runtime.schedules).some((key) =>
        key.startsWith(`${project.id}/`),
      ) ||
      Object.entries(runtime.runs).some(
        ([key, run]) => key.startsWith(`${project.id}/`) && isCaseActive(run),
      ) ||
      Object.values(suiteRuntime.runs).some(
        (run) => run.projectId === project.id && isSuiteActive(run),
      )
    );
  }
  function deleteProject(project: Project) {
    if (isDeleteLocked(project))
      throw new Error(tr("请先停止该项目正在运行的用例，再删除项目。"));
    const next = deleteProjectWorkspace(workspaceRef.current, project.id);
    ++projectEpoch.current;
    workspaceRef.current = next;
    setWs(next);
    sendHistory.clear(project.id);
    setFieldScope({ template: "", path: [] });
    setSelected(
      next.templates.find((t) => t.id === next.activeTemplate)?.fields[0]?.id ??
        "",
    );
    setConfigurationError("");
    if (!saveBlocked) setNotice("");
    setProjectNotice(`已删除项目「${project.name || tr("未命名项目")}」`);
    if (activeProjectId === project.id) setActiveProjectId(null);
  }
  async function enterConsole() {
    if (!activeProject) return;
    const check = projectReadiness(ws, activeProject);
    if (check.issues.length) {
      setConfigurationError(check.issues.join("；"));
      setPage("review");
      return;
    }
    setCheckingProject(true);
    setConfigurationError("");
    const epoch = projectEpoch.current;
    const configuration = JSON.stringify({
      project: activeProject,
      template: ws.templates.find((t) => t.id === activeProject.templateId),
      connections: ws.connections.filter((c) =>
        activeProject.connectionIds.includes(c.id),
      ),
    });
    try {
      const template = ws.templates.find(
        (t) => t.id === activeProject.templateId,
      )!;
      const projectConnections = ws.connections.filter((c) =>
        activeProject.connectionIds.includes(c.id),
      );
      const skipPacketBuild =
        projectConnections.length > 0 &&
        projectConnections.every(
          (c) => c.protocol === "websocket" || c.protocol === "kafka",
        ) &&
        !template.fields.some((f) => f.enabled);
      if (native && !skipPacketBuild) {
        await invoke<Packet>("build_packet", {
          request: {
            fields: template.fields,
            variables: template.variables,
            sequence: 0,
          },
          suffix: "",
        });
      }
      if (epoch !== projectEpoch.current) return;
      const latest = workspaceRef.current;
      const currentProject = latest.projects?.find(
        (p) => p.id === activeProject.id,
      );
      if (
        !currentProject ||
        configuration !==
          JSON.stringify({
            project: currentProject,
            template: latest.templates.find(
              (t) => t.id === currentProject.templateId,
            ),
            connections: latest.connections.filter((c) =>
              currentProject.connectionIds.includes(c.id),
            ),
          })
      )
        throw new Error(tr("配置已变化，请重新完成检查。"));
      setWs((old) => ({
        ...old,
        activeConnection: activeProject.connectionIds.includes(
          old.activeConnection,
        )
          ? old.activeConnection
          : activeProject.connectionIds[0],
        projects: old.projects?.map((p) =>
          p.id === activeProject.id ? { ...p, configured: true } : p,
        ),
      }));
      setPage("console");
    } catch (error) {
      if (epoch !== projectEpoch.current) return;
      setConfigurationError(String(error));
      setPage("review");
    } finally {
      setCheckingProject(false);
    }
  }
  const menuIds = (
    area === "configuration"
      ? [
          "project",
          "connections",
          "workbench",
          "review",
          "diff",
          "nifi",
          "tools",
        ]
      : ["console", "cases", "suites", "history", "diff", "nifi", "tools"]
  ) as (keyof typeof pages)[];
  const readiness = activeProject ? projectReadiness(ws, activeProject) : null;
  const projectActiveRuns = Object.entries(runtime.runs).filter(
    ([key, run]) =>
      key.startsWith(`${activeProject?.id}/`) && isCaseActive(run),
  );
  const projectActiveSuites = Object.values(suiteRuntime.runs).filter(
    (run) => run.projectId === activeProject?.id && isSuiteActive(run),
  );
  const projectPlans = Object.keys(runtime.schedules).filter((key) =>
    key.startsWith(`${activeProject?.id}/`),
  );
  const projectTasks = new Set([
    ...projectPlans,
    ...projectActiveRuns.map(([key]) => key),
  ]);
  const consoleView =
    page === "cases" || page === "values" || page === "events"
      ? page
      : "overview";
  const McpIcon = mcpBusy ? McpSpinner : mcpInfo?.enabled ? PlugZap : Plug;
  const mcpLabel = mcpInfo
    ? "MCP · " + (mcpInfo.enabled ? tr("已开启") : tr("已关闭"))
    : mcpError || tr("正在读取 MCP 设置…");
  const serviceActions = (
    <>
      <div ref={setUpdateTarget} />
      {native && (
        <Button
          type="button"
          role="switch"
          aria-label={tr("启用 MCP 服务")}
          aria-checked={!!mcpInfo?.enabled}
          aria-busy={mcpBusy}
          title={mcpLabel}
          variant="ghost"
          size="icon"
          className="h-9 w-9 p-0"
          style={
            mcpInfo?.enabled
              ? { color: "var(--online)", background: "var(--tx-bg)" }
              : { color: "var(--muted)" }
          }
          disabled={mcpBusy || !mcpInfo}
          onClick={toggleMcp}
        >
          <McpIcon
            aria-hidden="true"
            className={
              mcpBusy
                ? "size-[18px] animate-spin motion-reduce:animate-none"
                : "size-[18px]"
            }
          />
        </Button>
      )}
    </>
  );
  return (
    <>
      <AppUpdates blocked={hasTasks} target={updateTarget} />
      {!activeProject && (
        <ProjectPicker
          ws={ws}
          onSelect={selectProject}
          onCreate={createProject}
          onImport={() => importInput.current?.click()}
          onDelete={deleteProject}
          isDeleteLocked={isDeleteLocked}
          error={notice}
          status={projectNotice}
          headerActions={serviceActions}
        />
      )}
      <div
        className={`app-shell ${area}-shell`}
        data-sidebar={sidebarExpanded ? "expanded" : "collapsed"}
        hidden={!activeProject}
      >
        <header className="workspace-topbar">
          <div className="workspace-navigation">
            <Button
              variant="ghost"
              size="icon"
              className="h-9 w-9 shrink-0"
              aria-label={sidebarExpanded ? tr("收起侧边栏") : tr("展开侧边栏")}
              title={sidebarExpanded ? tr("收起侧边栏") : tr("展开侧边栏")}
              aria-expanded={sidebarExpanded}
              aria-controls="project-sidebar"
              onClick={() => setSidebarExpanded((expanded) => !expanded)}
            >
              {sidebarExpanded ? (
                <PanelLeftClose size={18} />
              ) : (
                <PanelLeftOpen size={18} />
              )}
            </Button>
            <span className="workspace-identity">
              <Zap size={18} /> SendP <small>{activeProject?.name}</small>
            </span>
          </div>
          <div className="area-switch" aria-label={tr("主区域")}>
            <button
              className={area === "configuration" ? "active" : ""}
              aria-pressed={area === "configuration"}
              onClick={() => setPage("project")}
            >
              <Settings2 size={15} />
              {tr("项目配置")}
            </button>
            <button
              className={area === "sending" ? "active" : ""}
              aria-pressed={area === "sending"}
              disabled={checkingProject}
              onClick={() => void enterConsole()}
            >
              <Activity size={15} />
              {tr("发送控制台")}
            </button>
          </div>
          <div className="app-header-actions">
            {activeProject && serviceActions}
            <ThemeControl />
          </div>
        </header>
        <aside
          id="project-sidebar"
          className="sidebar"
          inert={!sidebarExpanded}
          aria-hidden={!sidebarExpanded}
        >
          <button
            className="project-switch"
            onClick={leaveProject}
            aria-label={`${tr("切换项目")}: ${activeProject?.name ?? ""}`}
            title={activeProject?.name ?? tr("切换项目")}
          >
            <FolderOpen size={18} />
            <span>
              <strong>{activeProject?.name}</strong>
              <small>{tr("切换项目")}</small>
            </span>
            <ChevronDown size={14} />
          </button>
          <div className="rail-heading">
            {area === "configuration" ? tr("配置菜单") : tr("发送菜单")}
          </div>
          <nav
            aria-label={
              area === "configuration" ? tr("配置菜单") : tr("发送菜单")
            }
            className="area-menu"
            key={area}
          >
            <span className="nav-active-cursor" aria-hidden="true" />
            {menuIds.map((id) => {
              const item = pages[id];
              return (
                <button
                  key={id}
                  className={`nav-item ${page === id ? "active" : ""}`}
                  aria-current={page === id ? "page" : undefined}
                  onClick={() => setPage(id)}
                >
                  <item.icon size={17} />
                  <span>{item.label}</span>
                  {page === id && <ChevronRight size={13} />}
                </button>
              );
            })}
          </nav>
          {area === "configuration" && readiness && (
            <div className="setup-progress">
              <span>
                {tr("配置进度")}{" "}
                <b>
                  {
                    [
                      readiness.project,
                      readiness.addresses,
                      readiness.packet,
                    ].filter(Boolean).length
                  }{" "}
                  / 3
                </b>
              </span>
              <div>
                {[readiness.project, readiness.addresses, readiness.packet].map(
                  (done, i) => (
                    <i className={done ? "done" : ""} key={i} />
                  ),
                )}
              </div>
              <p>{tr("先完成地址与报文配置，再创建发送用例。")}</p>
            </div>
          )}
          {area === "sending" && (
            <div className="rail-live-summary">
              <span
                className={`status-dot ${projectActiveRuns.length || projectActiveSuites.length ? "live" : ""}`}
              />
              <strong>
                {projectActiveSuites.length
                  ? `${projectActiveSuites.length} ${tr("个套件")} · ${projectActiveRuns.length} ${tr("个用例执行中")}`
                  : `${projectActiveRuns.length} ${tr("个用例执行中")}`}
              </strong>
              <p>
                {projectPlans.length
                  ? `${projectPlans.length}${tr(" 个定时已启用，退出后取消。")}`
                  : tr("任务在切换页面后持续运行。")}
              </p>
              {(projectTasks.size > 0 || projectActiveSuites.length > 0) && (
                <button
                  className="danger-outline"
                  onClick={() => {
                    if (activeProject) {
                      void suiteRuntime.stopProjectSuites(activeProject.id);
                    }
                    for (const key of projectTasks) void runtime.stop(key);
                  }}
                >
                  <Square size={13} />
                  {projectPlans.length
                    ? tr("停止并取消定时")
                    : tr("停止项目任务")}
                </button>
              )}
            </div>
          )}
          <div className="sidebar-bottom">
            {area === "sending" && (
              <button onClick={() => setPage("project")}>
                <Settings2 size={15} />
                {tr("项目设置")}
              </button>
            )}
            <button onClick={() => importInput.current?.click()}>
              <FolderOpen size={15} />
              {tr("导入配置 / 模板")}
            </button>
            <button onClick={() => exportData("sendp-workspace.json", ws)}>
              <Download size={15} />
              {tr("导出工作区")}
            </button>
            <button onClick={() => setModal("help")}>
              <FileCode2 size={15} />
              {tr("使用说明")}
            </button>
            <div className="runtime">
              <span
                className={`status-dot ${native && runtime.ready ? "live" : ""}`}
              />
              {native ? tr("Rust 原生网络引擎") : tr("浏览器布局预览")}
            </div>
          </div>
        </aside>
        <main className="main">
          <header className="topbar">
            <div className="breadcrumb">
              {activeProject?.name}
              <span>/</span>
              <b>{pages[page].label}</b>
            </div>
            <span className="local-badge">
              <Radio size={13} />
              {tr("本地工作区 · 自动保存")}
            </span>
          </header>
          {notice && (
            <div className="notice" role="status">
              {notice}
              <button
                className="icon-btn"
                aria-label={tr("关闭通知")}
                onClick={() => setNotice("")}
              >
                <X size={15} />
              </button>
            </div>
          )}
          {!native && page !== "tools" && page !== "diff" && (
            <div className="browser-banner">
              {tr(
                "浏览器预览模式：可配置项目与用例，实际网络发送请使用桌面应用。",
              )}
            </div>
          )}
          <div className="page-scene" ref={scene}>
            <section className="page-heading">
              <div>
                <h1 tabIndex={-1}>{pages[page].label}</h1>
                <p>{pages[page].description}</p>
              </div>
              {page === "tools" || page === "diff" ? null : area ===
                "configuration" ? (
                <button
                  className="primary"
                  disabled={checkingProject}
                  onClick={() =>
                    page === "project"
                      ? setPage("connections")
                      : page === "connections"
                        ? setPage("workbench")
                        : page === "workbench"
                          ? setPage("review")
                          : void enterConsole()
                  }
                >
                  {page === "review" ? tr("进入发送控制台") : tr("下一步")}
                  <ChevronRight size={15} />
                </button>
              ) : (
                <button onClick={() => setPage("project")}>
                  <Settings2 size={15} />
                  {tr("项目设置")}
                </button>
              )}
            </section>
            {activeProject &&
              (page === "project" ||
                page === "connections" ||
                page === "review") && (
                <ProjectSettings
                  ws={ws}
                  project={activeProject}
                  page={page}
                  setWs={setWs}
                  lockedIds={lockedConnections}
                  onPacket={() => setPage("workbench")}
                  onAddresses={() => setPage("connections")}
                  onReview={() => setPage("review")}
                  onEnter={() => void enterConsole()}
                  busy={checkingProject}
                  error={configurationError}
                  onDelete={deleteProject}
                  deleteLocked={isDeleteLocked(activeProject)}
                />
              )}
            {activeProject && (
              <div
                hidden={
                  !["console", "cases", "values", "events"].includes(page)
                }
              >
                <ProjectConsole
                  key={`${activeProject.id}/${activeProject.templateId}/${t.signalTable?.id ?? "builtin"}`}
                  ws={ws}
                  setWs={setWs}
                  runtime={runtime}
                  suiteLocked={projectActiveSuites.length > 0}
                  projectId={activeProject.id}
                  view={consoleView}
                  onViewChange={(view) =>
                    setPage(view === "overview" ? "console" : view)
                  }
                  editConnection={(id) => {
                    setWs((w) => ({ ...w, activeConnection: id }));
                    setPage("connections");
                  }}
                  editTemplate={(id) => {
                    setWs((w) => ({ ...w, activeTemplate: id }));
                    setSelected(
                      ws.templates.find((t) => t.id === id)?.fields[0]?.id ??
                        "",
                    );
                    setFieldScope({ template: "", path: [] });
                    setMode("builder");
                    setPage("workbench");
                  }}
                  exportWorkspace={() => exportData("sendp-workspace.json", ws)}
                />
              </div>
            )}
            {page === "workbench" && (
              <>
                {activeProject && templateMode(t) === "excel" && (
                  <SignalTableImport
                    key={`point-import-${activeProject.id}-${t.id}`}
                    template={t}
                    project={activeProject}
                    definitions={caseSignals(t, catalog.signals, catalog.table)}
                    defaultFullTable={
                      activeProject.connectionIds.length > 0 &&
                      activeProject.connectionIds.every(
                        (id) =>
                          ws.connections.find((c) => c.id === id)?.protocol ===
                          "kafka",
                      )
                    }
                    locked={
                      catalog.loading ||
                      projectActiveRuns.length > 0 ||
                      activeProject.connectionIds.some((id) =>
                        lockedConnections.has(id),
                      )
                    }
                    onApply={async (table) => {
                      const snapshot = workspaceRef.current;
                      if (snapshot !== ws)
                        throw new Error(tr("配置已更新，请重新检查导入结果。"));
                      const next = applyPointTable(
                        snapshot,
                        activeProject,
                        t,
                        table,
                        caseSignals(t, catalog.signals, catalog.table),
                      );
                      validateWorkspace(next);
                      await putPointTables([table]);
                      if (workspaceRef.current !== snapshot)
                        throw new Error(
                          tr("保存期间配置已更新，请重新应用点表。"),
                        );
                      setWs(next);
                      setSelected(table.source.fieldId);
                      setFieldScope({ template: t.id, path: [] });
                      setNotice(
                        table.source.fullTable
                          ? `已应用全量信号表：${table.source.signalCount} 个唯一 VID 信号。可直接完成检查并创建发送到 Kafka 的用例。`
                          : `已应用项目点表：${table.source.signalCount} 个信号。请检查报文头、分包序号和校验配置后完成检查。`,
                      );
                    }}
                  />
                )}
                {templateMode(t) === "excel" &&
                  catalog.table &&
                  !catalog.table.source.fullTable && (
                    <SignalByteMap
                      key={catalog.table.source.id}
                      table={catalog.table}
                    />
                  )}
                <div className="workbench-grid">
                  <section className="builder panel">
                    <div className="panel-heading">
                      <div>
                        <Braces size={17} />
                        <h2>{tr("报文构造")}</h2>
                      </div>
                      <div className="row">
                        <span className="packet-project-label">
                          {projectTemplateName(ws, t)}
                        </span>
                      </div>
                    </div>
                    <div className="mode-tabs">
                      {[
                        ["builder", tr("结构化报文")],
                        ["hex", "HEX"],
                        ["text", tr("文本")],
                        ["json", "JSON"],
                        ["file", tr("文件")],
                      ].map(([id, name]) => (
                        <button
                          key={id}
                          className={mode === id ? "active" : ""}
                          onClick={() => {
                            setMode(id);
                            if (id === "json") setSuffix("");
                          }}
                        >
                          {name}
                        </button>
                      ))}
                    </div>
                    {mode === "builder" ? (
                      <>
                        {previewError && (
                          <div
                            className="preview-error packet-layout-error"
                            role="alert"
                          >
                            <strong>{tr("报文预览生成失败")}</strong>
                            <p>{previewError}</p>
                            <p>
                              {packet
                                ? tr("下方显示当前结构的实际字节数。")
                                : tr(
                                    "各行独立计算字节数，无法构造的字段显示 —；请修正上述问题后重试整帧预览。",
                                  )}
                            </p>
                            <Button
                              variant="outline"
                              onClick={() =>
                                setSequence((version) => version + 1)
                              }
                            >
                              {tr("重新预览")}
                            </Button>
                          </div>
                        )}
                        {path.length > 0 && (
                          <nav
                            className="field-path"
                            aria-label={tr("字段层级")}
                          >
                            {levels.map((level, index) => (
                              <div className="row" key={index}>
                                {index > 0 && <ChevronRight size={13} />}
                                {index === path.length ? (
                                  <span aria-current="location">
                                    {level.name}
                                  </span>
                                ) : (
                                  <button
                                    onClick={() =>
                                      selectScope(
                                        path.slice(0, index),
                                        path[index],
                                      )
                                    }
                                  >
                                    {level.name}
                                  </button>
                                )}
                              </div>
                            ))}
                          </nav>
                        )}
                        <div className="field-table-wrap">
                          <table className="field-table">
                            <thead>
                              <tr>
                                <th className="check-cell">{tr("启用")}</th>
                                <th>{tr("字段名称")}</th>
                                <th>{tr("类型")}</th>
                                <th>{tr("值 / 规则")}</th>
                                <th>{tr("字节")}</th>
                              </tr>
                            </thead>
                            <tbody>
                              {siblings.map((f) => {
                                const span = spanById.get(f.id);
                                return (
                                  <tr
                                    key={f.id}
                                    draggable
                                    onDragStart={(e) => {
                                      setDragging(f.id);
                                      e.dataTransfer.setData(
                                        "text/plain",
                                        f.id,
                                      );
                                    }}
                                    onDragEnd={() => setDragging("")}
                                    onDragOver={(e) => e.preventDefault()}
                                    onDrop={(e) => {
                                      e.preventDefault();
                                      if (!dragging || dragging === f.id)
                                        return;
                                      const fields = [...siblings];
                                      const from = fields.findIndex(
                                        (x) => x.id === dragging,
                                      );
                                      if (from < 0) return;
                                      const [moved] = fields.splice(from, 1);
                                      fields.splice(
                                        siblings.findIndex(
                                          (x) => x.id === f.id,
                                        ),
                                        0,
                                        moved,
                                      );
                                      editFields(() => fields);
                                      setDragging("");
                                    }}
                                    className={`${selected === f.id ? "selected" : ""} ${!f.enabled ? "disabled-row" : ""}`}
                                    style={
                                      selected === f.id
                                        ? ({
                                            "--conductor": conductor,
                                            "--conductor-wash": conductorWash,
                                          } as CSSProperties)
                                        : undefined
                                    }
                                    onClick={() => setSelected(f.id)}
                                  >
                                    <td className="check-cell">
                                      <input
                                        aria-label={`${tr("启用 ")}${f.name}`}
                                        type="checkbox"
                                        checked={f.enabled}
                                        onChange={(e) =>
                                          updateField(
                                            { enabled: e.target.checked },
                                            f.id,
                                          )
                                        }
                                        onClick={(e) => e.stopPropagation()}
                                      />
                                    </td>
                                    <td>
                                      <div className="field-name-cell">
                                        <button
                                          className="field-name"
                                          onClick={() => setSelected(f.id)}
                                        >
                                          {f.name}
                                        </button>
                                        {f.kind === "group" &&
                                          path.length < MAX_FIELD_DEPTH && (
                                            <button
                                              className="icon-btn"
                                              aria-label={`${tr("打开子字段 ")}${f.name}`}
                                              onClick={(e) => {
                                                e.stopPropagation();
                                                selectScope(
                                                  [...path, f.id],
                                                  f.children[0]?.id,
                                                );
                                              }}
                                            >
                                              <ChevronRight size={14} />
                                            </button>
                                          )}
                                      </div>
                                    </td>
                                    <td>
                                      <span className="type-tag">{f.kind}</span>
                                    </td>
                                    <td className="mono value-cell">
                                      {f.kind === "length"
                                        ? tr("len(引用字段)")
                                        : [
                                              "crc16",
                                              "crc32",
                                              "sum8",
                                              "xor8",
                                            ].includes(f.kind)
                                          ? `${f.kind}${tr("(引用字段)")}`
                                          : f.kind === "group"
                                            ? `${f.children.length}${tr(" 个子字段 × ")}${f.repeat}`
                                            : f.kind === "datetime8"
                                              ? tr("当前时间")
                                              : f.value.slice(0, 120) || "—"}
                                    </td>
                                    <td
                                      className="mono muted"
                                      title={fieldLengths[f.id]?.error}
                                    >
                                      {span?.length ??
                                        fieldLengths[f.id]?.length ??
                                        "—"}
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                          {!siblings.length && (
                            <div className="empty-inline">
                              {path.length ? tr("添加子字段") : tr("添加字段")}
                              {tr("，开始定义报文结构。")}
                            </div>
                          )}
                        </div>
                        <div className="field-toolbar">
                          <Button
                            disabled={siblings.length >= 512}
                            onClick={() => {
                              const f = field();
                              editFields((fields) => [...fields, f]);
                              setSelected(f.id);
                            }}
                          >
                            <Plus size={14} />
                            {tr("添加字段")}
                          </Button>
                          <div className="row">
                            <button
                              className="icon-btn"
                              aria-label={tr("字段上移")}
                              disabled={fieldIndex <= 0}
                              onClick={() => moveField(-1)}
                            >
                              <ChevronUp size={15} />
                            </button>
                            <button
                              className="icon-btn"
                              aria-label={tr("字段下移")}
                              disabled={
                                fieldIndex < 0 ||
                                fieldIndex === siblings.length - 1
                              }
                              onClick={() => moveField(1)}
                            >
                              <ChevronDown size={15} />
                            </button>
                            <button
                              className="icon-btn"
                              aria-label={tr("复制字段")}
                              disabled={!activeField || siblings.length >= 512}
                              onClick={() => {
                                if (!activeField) return;
                                const copy = copyField(activeField);
                                editFields((fields) =>
                                  fields.flatMap((field) =>
                                    field.id === activeField.id
                                      ? [field, copy]
                                      : [field],
                                  ),
                                );
                                setSelected(copy.id);
                              }}
                            >
                              <Copy size={15} />
                            </button>
                            <button
                              className="icon-btn"
                              aria-label={tr("删除字段")}
                              disabled={!activeField}
                              onClick={() => {
                                editFields((fields) =>
                                  fields.filter((f) => f.id !== selected),
                                );
                                setSelected("");
                              }}
                            >
                              <Trash2 size={15} />
                            </button>
                          </div>
                        </div>
                        {(t.signalTable || t.profile === "pma8t-v08") &&
                          t.fields.some(
                            (field) =>
                              field.id ===
                                (t.signalTable?.fieldId ?? "payload") &&
                              field.kind === "hex",
                          ) && (
                            <Pma8tSignalEditor
                              template={t}
                              locked={
                                projectActiveRuns.length > 0 ||
                                !!activeProject?.connectionIds.some((id) =>
                                  lockedConnections.has(id),
                                )
                              }
                              onDelete={
                                activeProject && t.signalTable
                                  ? async (ids) => {
                                      if (
                                        projectActiveRuns.length ||
                                        activeProject.connectionIds.some((id) =>
                                          lockedConnections.has(id),
                                        )
                                      )
                                        throw new Error(
                                          tr(
                                            "请先停止当前项目任务并关闭连接。",
                                          ),
                                        );
                                      const snapshot = workspaceRef.current;
                                      if (snapshot !== ws || !catalog.table)
                                        throw new Error(
                                          tr("点表已更新，请重新选择信号。"),
                                        );
                                      const next = removePointSignals(
                                        snapshot,
                                        activeProject,
                                        t,
                                        catalog.table,
                                        ids,
                                      );
                                      validateWorkspace(next.workspace);
                                      if (next.table)
                                        await putPointTables([next.table]);
                                      if (workspaceRef.current !== snapshot)
                                        throw new Error(
                                          tr(
                                            "保存期间配置已更新，请重新选择信号后删除。",
                                          ),
                                        );
                                      setWs(next.workspace);
                                      setNotice(
                                        `已删除 ${next.removed} 个信号条目，清理 ${next.removedOverrides} 个用例覆盖值；报文载荷与信号偏移保持不变。`,
                                      );
                                    }
                                  : undefined
                              }
                              key={`pma8t-signals-${t.id}-${t.signalTable?.id ?? "builtin"}`}
                              value={
                                t.fields.find(
                                  (field) =>
                                    field.id ===
                                    (t.signalTable?.fieldId ?? "payload"),
                                )!.value
                              }
                              onChange={(value) =>
                                updateTemplate({
                                  fields: t.fields.map((field) =>
                                    field.id ===
                                    (t.signalTable?.fieldId ?? "payload")
                                      ? { ...field, value }
                                      : field,
                                  ),
                                })
                              }
                            />
                          )}
                      </>
                    ) : (
                      <div className="raw-editor">
                        {mode === "file" && (
                          <Button
                            variant="outline"
                            onClick={() => rawInput.current?.click()}
                          >
                            <Upload size={14} />
                            {tr("选择二进制文件")}
                          </Button>
                        )}
                        <Textarea
                          aria-label={tr("发送内容")}
                          spellCheck={false}
                          placeholder={
                            mode === "json"
                              ? '{ "type": "status", "value": 1 }'
                              : mode === "text"
                                ? tr("输入待发送文本…")
                                : "AA 55 01 00"
                          }
                          value={raw}
                          onChange={(e) => setRaw(e.target.value)}
                        />
                        <div className="row">
                          {mode === "text" && (
                            <>
                              <Select
                                value={encoding}
                                onValueChange={(v) => setEncoding(v)}
                              >
                                <SelectTrigger aria-label={tr("文本编码")}>
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                  {[
                                    "utf-8",
                                    "ascii",
                                    "gbk",
                                    "utf-16le",
                                    "utf-16be",
                                  ].map((x) => (
                                    <SelectItem key={x} value={x}>
                                      {x}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                              <label className="check-label">
                                <input
                                  type="checkbox"
                                  checked={escape}
                                  onChange={(e) => setEscape(e.target.checked)}
                                />
                                {tr("处理转义字符")}
                              </label>
                            </>
                          )}
                          <small>{tr("文件以 HEX 展示；最大 1 MiB")}</small>
                        </div>
                      </div>
                    )}
                    <div className="preview-stack">
                      {mode === "builder" && packet && (
                        <PacketByteChart
                          packet={packet}
                          selected={path[0] ?? selected}
                          selectField={(id) => selectScope([], id)}
                        />
                      )}
                      <div className="preview">
                        <div className="preview-heading">
                          <span>{tr("HEX 预览")}</span>
                          <div className="row">
                            <b>{packet?.bytes.length ?? 0} bytes</b>
                            <button
                              className="icon-btn"
                              aria-label={tr("导出预览为二进制")}
                              title={tr("导出预览为二进制")}
                              disabled={!packet?.bytes.length || !!previewError}
                              onClick={() => {
                                if (!packet?.bytes.length || previewError)
                                  return;
                                const { bytes } = packet;
                                void action(async () => {
                                  const file = await invoke<string | null>(
                                    "export_packet",
                                    { bytes },
                                  );
                                  if (file)
                                    setNotice(`${tr("已保存：")}${file}`);
                                });
                              }}
                            >
                              <Download size={13} />
                            </button>
                            <button
                              className="icon-btn"
                              aria-label={tr("复制 HEX")}
                              disabled={!packet || !!previewError}
                              onClick={() =>
                                action(() =>
                                  navigator.clipboard.writeText(packet!.hex),
                                )
                              }
                            >
                              <Copy size={13} />
                            </button>
                          </div>
                        </div>
                        {previewError && (
                          <div className="preview-error">{previewError}</div>
                        )}
                        {packet ? (
                          <div className="hex-grid">
                            {packet.bytes.slice(0, 4096).map((b, i) => {
                              const bytePath = bytePaths[i];
                              const field = bytePath.at(-1);
                              const highlighted =
                                !!activeField &&
                                path.every(
                                  (id, depth) => bytePath[depth]?.id === id,
                                ) &&
                                bytePath[path.length]?.id === activeField.id;
                              return (
                                <button
                                  key={i}
                                  className={highlighted ? "highlight" : ""}
                                  style={
                                    highlighted
                                      ? ({
                                          "--conductor": conductor,
                                          "--conductor-wash": conductorWash,
                                        } as CSSProperties)
                                      : undefined
                                  }
                                  title={`${bytePath.map((span) => span.name).join(" / ") || (mode === "builder" ? tr("追加结尾") : tr("数据"))}${tr(" · 偏移 ")}${i} (0x${i.toString(16)})`}
                                  onClick={() =>
                                    field &&
                                    selectScope(
                                      bytePath
                                        .slice(0, -1)
                                        .map((span) => span.id),
                                      field.id,
                                    )
                                  }
                                >
                                  {b
                                    .toString(16)
                                    .padStart(2, "0")
                                    .toUpperCase()}
                                </button>
                              );
                            })}
                          </div>
                        ) : (
                          <span className="muted">{tr("正在构造…")}</span>
                        )}
                        <div className="preview-footer">
                          <span>
                            {mode === "builder" && activeField
                              ? `${activeField.name}${tr(" · 首次偏移 ")}${activeSpan?.length ? activeSpan.offset : "—"}`
                              : mode === "builder"
                                ? tr("点击字节定位字段")
                                : tr("字节偏移从 0 开始")}
                            {packet &&
                              packet.bytes.length > 4096 &&
                              tr(" · 仅显示前 4096 字节")}
                          </span>
                          <span>
                            {mode === "builder"
                              ? tr("按字段字节序编码")
                              : encoding.toUpperCase()}
                          </span>
                        </div>
                      </div>
                    </div>
                  </section>
                  <aside className="inspector panel">
                    <div
                      className="panel-heading"
                      style={
                        activeField
                          ? ({ "--conductor": conductor } as CSSProperties)
                          : undefined
                      }
                    >
                      <div>
                        <Settings2 size={16} />
                        <h2>{tr("字段属性")}</h2>
                        {activeField && (
                          <span
                            className="conductor-mark"
                            style={{ background: conductor }}
                            aria-hidden="true"
                          />
                        )}
                      </div>
                      <span className="subtle">
                        {activeField?.kind || tr("未选择")}
                      </span>
                    </div>
                    {mode === "builder" && activeField ? (
                      <div className="inspector-body">
                        <Label name={tr("字段名称")}>
                          <Input
                            value={activeField.name}
                            onChange={(e) =>
                              updateField({ name: e.target.value })
                            }
                          />
                        </Label>
                        <Label name={tr("字段类型")}>
                          <Select
                            value={activeField.kind}
                            onValueChange={(v) =>
                              updateField({
                                kind: v,
                                size: null,
                                crc: null,
                              })
                            }
                          >
                            <SelectTrigger>
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              {Object.entries(kinds).map(([k, label]) => (
                                <SelectItem key={k} value={k}>
                                  {tr(label)}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </Label>
                        <FieldValueEditor
                          key={`${t.id}/${activeField.id}`}
                          field={activeField}
                          variables={t.variables}
                          onChange={(patch) =>
                            updateTemplate({
                              variables: patch.variables ?? t.variables,
                              fields:
                                patch.value === undefined
                                  ? t.fields
                                  : replaceFields(t.fields, path, (fields) =>
                                      fields.map((f) =>
                                        f.id === activeField.id
                                          ? { ...f, value: patch.value! }
                                          : f,
                                      ),
                                    ),
                            })
                          }
                        >
                          {activeField.kind === "file" && (
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => fieldInput.current?.click()}
                            >
                              <Upload size={13} />
                              {tr("加载文件")}
                            </Button>
                          )}
                        </FieldValueEditor>
                        <div className="form-grid">
                          {activeField.kind !== "datetime8" && (
                            <Label name={tr("字节序")}>
                              <Select
                                value={activeField.endian}
                                onValueChange={(v) =>
                                  updateField({ endian: v })
                                }
                              >
                                <SelectTrigger>
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                  <SelectItem value="le">
                                    {tr("小端 LE")}
                                  </SelectItem>
                                  <SelectItem value="be">
                                    {tr("大端 BE")}
                                  </SelectItem>
                                </SelectContent>
                              </Select>
                            </Label>
                          )}
                          <Label name={tr("重复次数")}>
                            <Input
                              value={activeField.repeat}
                              onChange={(e) =>
                                updateField({ repeat: e.target.value })
                              }
                            />
                          </Label>
                        </div>
                        {activeField.kind === "datetime8" && (
                          <>
                            <Label
                              name={tr("时区偏移 / 分钟")}
                              hint={tr(
                                "UTC 填 0，北京时间（UTC+08:00）填 480。",
                              )}
                            >
                              <DateTimeOffsetInput
                                key={JSON.stringify([
                                  t.id,
                                  ...path,
                                  activeField.id,
                                ])}
                                value={dateTimeConfig.offsetMinutes}
                                onChange={(offsetMinutes) =>
                                  updateField({
                                    datetime: {
                                      ...dateTimeConfig,
                                      offsetMinutes,
                                    },
                                  })
                                }
                              />
                            </Label>
                            <Label
                              name={tr("毫秒编码")}
                              hint={tr(
                                "只影响最后两个字节。前六字节按年、月、日、时、分、秒输出。",
                              )}
                            >
                              <Select
                                value={dateTimeConfig.millisEncoding}
                                onValueChange={(v) =>
                                  updateField({
                                    datetime: {
                                      ...dateTimeConfig,
                                      millisEncoding:
                                        v as DateTimeConfig["millisEncoding"],
                                    },
                                  })
                                }
                              >
                                <SelectTrigger>
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                  {Object.entries(millisEncodings).map(
                                    ([id, label]) => (
                                      <SelectItem key={id} value={id}>
                                        {tr(label)}
                                      </SelectItem>
                                    ),
                                  )}
                                </SelectContent>
                              </Select>
                            </Label>
                            <Button
                              variant="outline"
                              disabled={!native}
                              onClick={() =>
                                setSequence((version) => version + 1)
                              }
                            >
                              <RotateCcw size={14} />
                              {tr("刷新时间预览")}
                            </Button>
                          </>
                        )}
                        {activeField.kind === "string" && (
                          <Label name={tr("字符编码")}>
                            <Select
                              value={activeField.encoding}
                              onValueChange={(v) =>
                                updateField({ encoding: v })
                              }
                            >
                              <SelectTrigger>
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                {[
                                  "utf-8",
                                  "ascii",
                                  "gbk",
                                  "utf-16le",
                                  "utf-16be",
                                ].map((x) => (
                                  <SelectItem key={x} value={x}>
                                    {x}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </Label>
                        )}
                        {["hex", "string", "file", "group", "length"].includes(
                          activeField.kind,
                        ) && (
                          <div className="form-grid">
                            <Label
                              name={
                                activeField.kind === "length"
                                  ? tr("输出宽度 / 字节")
                                  : tr("固定长度 / 字节")
                              }
                            >
                              <Input
                                type="number"
                                min={0}
                                placeholder={tr("自动")}
                                value={activeField.size ?? ""}
                                onChange={(e) =>
                                  updateField({
                                    size:
                                      e.target.value === ""
                                        ? null
                                        : Number(e.target.value),
                                  })
                                }
                              />
                            </Label>
                            <Label
                              name={
                                activeField.kind === "length"
                                  ? tr("长度偏移")
                                  : tr("补齐字节 / 十进制")
                              }
                            >
                              <Num
                                value={
                                  activeField.kind === "length"
                                    ? activeField.offset
                                    : activeField.pad
                                }
                                min={
                                  activeField.kind === "length" ? -1048576 : 0
                                }
                                max={
                                  activeField.kind === "length" ? 1048576 : 255
                                }
                                onChange={(n) =>
                                  updateField(
                                    activeField.kind === "length"
                                      ? { offset: n }
                                      : { pad: n },
                                  )
                                }
                              />
                            </Label>
                          </div>
                        )}
                        {["string", "hex", "file", "group"].includes(
                          activeField.kind,
                        ) && (
                          <Label name={tr("补齐方向")}>
                            <Select
                              value={activeField.padSide ?? "end"}
                              onValueChange={(v) =>
                                updateField({
                                  padSide: v as "start" | "end",
                                })
                              }
                            >
                              <SelectTrigger>
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                <SelectItem value="start">
                                  {tr("前补齐")}
                                </SelectItem>
                                <SelectItem value="end">
                                  {tr("后补齐")}
                                </SelectItem>
                              </SelectContent>
                            </Select>
                          </Label>
                        )}
                        {["string", "hex", "file", "group"].includes(
                          activeField.kind,
                        ) && (
                          <label className="check-label">
                            <input
                              type="checkbox"
                              checked={activeField.truncate}
                              onChange={(e) =>
                                updateField({ truncate: e.target.checked })
                              }
                            />
                            {tr("允许截断超长内容")}
                          </label>
                        )}
                        {["length", "crc16", "crc32", "sum8", "xor8"].includes(
                          activeField.kind,
                        ) && (
                          <FieldRange
                            active={activeField}
                            siblings={siblings}
                            onChange={(range) => updateField({ range })}
                          />
                        )}
                        <details>
                          <summary>{tr("条件输出")}</summary>
                          <Label name={tr("变量名（留空关闭）")}>
                            <Input
                              value={activeField.condition?.variable || ""}
                              onChange={(e) =>
                                updateField({
                                  condition: e.target.value
                                    ? {
                                        variable: e.target.value,
                                        equals:
                                          activeField.condition?.equals || "",
                                      }
                                    : null,
                                })
                              }
                            />
                          </Label>
                          {activeField.condition && (
                            <Label name={tr("等于")}>
                              <Input
                                value={activeField.condition.equals}
                                onChange={(e) =>
                                  updateField({
                                    condition: {
                                      ...activeField.condition!,
                                      equals: e.target.value,
                                    },
                                  })
                                }
                              />
                            </Label>
                          )}
                        </details>
                        {activeField.kind === "group" &&
                          path.length < MAX_FIELD_DEPTH && (
                            <Button
                              variant="outline"
                              onClick={() =>
                                selectScope(
                                  [...path, activeField.id],
                                  activeField.children[0]?.id,
                                )
                              }
                            >
                              {tr("编辑子字段")} <ChevronRight size={14} />
                            </Button>
                          )}
                        {["crc16", "crc32"].includes(activeField.kind) && (
                          <details>
                            <summary>{tr("自定义 CRC 参数")}</summary>
                            <p className="help-text">
                              {tr(
                                "CRC16 默认 MODBUS；CRC32 默认 ISO-HDLC。反射模式使用反射多项式。null 恢复默认。",
                              )}
                            </p>
                            <JsonEditor
                              key={`${activeField.id}-crc`}
                              value={
                                activeField.crc ||
                                (activeField.kind === "crc32"
                                  ? {
                                      polynomial: 3988292384,
                                      initial: 4294967295,
                                      xorOut: 4294967295,
                                      reflected: true,
                                    }
                                  : {
                                      polynomial: 40961,
                                      initial: 65535,
                                      xorOut: 0,
                                      reflected: true,
                                    })
                              }
                              label={tr("CRC 参数 JSON")}
                              onApply={(v) => {
                                const check = {
                                  ...t,
                                  fields: [{ ...activeField, crc: v }],
                                };
                                validateTemplate(check);
                                updateField({ crc: v as Field["crc"] });
                              }}
                            />
                          </details>
                        )}
                        <div className="field-id">
                          {tr("字段 ID")} <code>{activeField.id}</code>
                        </div>
                      </div>
                    ) : (
                      <div className="inspector-empty">
                        <Braces size={28} />
                        <p>
                          {tr("选择一个字段")}
                          <br />
                          {tr("编辑它的编码规则")}
                        </p>
                      </div>
                    )}
                  </aside>
                </div>
                <div className="packet-setup-footer panel">
                  <span>
                    <Check size={16} />
                    {tr("动态字段会在每次实际发送时重新构造。")}
                  </span>
                  <Button onClick={() => setPage("review")}>
                    {tr("检查配置并继续")}
                    <ChevronRight size={15} />
                  </Button>
                </div>
              </>
            )}
            {page === "templates" && (
              <section className="panel template-page">
                <div className="panel-heading">
                  <h2>
                    {tr("模板库 ·")} {ws.templates.length}
                  </h2>
                  <div className="row">
                    <button
                      onClick={() => {
                        const preset: Template = {
                          id: uid(),
                          name: tr("Excel 信号表模板"),
                          mode: "excel",
                          description: "",
                          fields: [],
                          variables: {},
                        };
                        setWs((workspace) => ({
                          ...workspace,
                          templates: [...workspace.templates, preset],
                          activeTemplate: preset.id,
                        }));
                        setMode("builder");
                        setPage("workbench");
                      }}
                    >
                      {tr("Excel 信号表模板")}
                    </button>
                    <button onClick={() => importInput.current?.click()}>
                      <Upload size={14} />
                      {tr("导入")}
                    </button>
                    <button
                      className="primary"
                      onClick={() => {
                        const next: Template = {
                          id: uid(),
                          name: tr("空模板"),
                          mode: "manual",
                          description: "",
                          fields: [],
                          variables: {},
                        };
                        setWs((w) => ({
                          ...w,
                          templates: [...w.templates, next],
                          activeTemplate: next.id,
                        }));
                        setSelected(next.fields[0]?.id || "");
                      }}
                    >
                      <Plus size={14} />
                      {tr("空模板")}
                    </button>
                  </div>
                </div>
                {ws.templates.map((template) => (
                  <div
                    className={`template-row ${template.id === t.id ? "selected" : ""}`}
                    key={template.id}
                  >
                    <span className="template-icon">
                      <Braces size={22} />
                    </span>
                    <div>
                      <strong>{template.name}</strong>
                      <p>
                        {template.description || tr("自定义协议模板")} ·{" "}
                        {template.fields.length} {tr("个字段")}
                      </p>
                    </div>
                    <button
                      onClick={() => {
                        setWs((w) => ({ ...w, activeTemplate: template.id }));
                        setFieldScope({ template: "", path: [] });
                        setSelected(template.fields[0]?.id || "");
                        if (template.profile === "pma8t-v08")
                          setMode("builder");
                        setPage("workbench");
                      }}
                    >
                      {tr("在工作台打开")}
                    </button>
                    <button
                      className="icon-btn"
                      aria-label={`导出 ${template.name}`}
                      onClick={() =>
                        exportData("sendp-template.json", template)
                      }
                    >
                      <Download size={16} />
                    </button>
                    <button
                      className="icon-btn"
                      aria-label={`删除 ${template.name}`}
                      disabled={
                        ws.templates.length === 1 ||
                        hasTasks ||
                        ws.projects?.some((p) => p.templateId === template.id)
                      }
                      onClick={() =>
                        setWs((w) => ({
                          ...w,
                          templates: w.templates.filter(
                            (x) => x.id !== template.id,
                          ),
                          activeTemplate:
                            w.activeTemplate === template.id
                              ? w.templates.find((x) => x.id !== template.id)!
                                  .id
                              : w.activeTemplate,
                        }))
                      }
                    >
                      <Trash2 size={16} />
                    </button>
                  </div>
                ))}
                <div className="template-edit">
                  <h3>{tr("当前模板信息")}</h3>
                  <div className="form-grid">
                    <Label name={tr("模板名称")}>
                      <input
                        value={t.name}
                        onChange={(e) =>
                          updateTemplate({ name: e.target.value })
                        }
                      />
                    </Label>
                    <Label name={tr("描述")}>
                      <input
                        value={t.description}
                        onChange={(e) =>
                          updateTemplate({ description: e.target.value })
                        }
                      />
                    </Label>
                  </div>
                  <details>
                    <summary>{tr("完整模板 JSON · 高级编辑")}</summary>
                    <JsonEditor
                      key={`${t.id}-${page}`}
                      value={t}
                      label={tr("完整模板 JSON")}
                      onApply={(v) => {
                        validateTemplate(v);
                        updateTemplate({
                          ...migratePma8tTemplate(v),
                          id: t.id,
                        });
                      }}
                    />
                  </details>
                </div>
              </section>
            )}
            {activeProject && page === "suites" && (
              <Suspense
                fallback={
                  <p className="help-text suite-panel-empty" role="status">
                    {tr("正在加载测试套件…")}
                  </p>
                }
              >
                <TestSuitePanel
                  key={activeProject.id}
                  ws={ws}
                  setWs={setWs}
                  project={activeProject}
                  template={t}
                  catalogSignals={catalog.signals}
                  catalogTable={catalog.table}
                  suiteRuntime={suiteRuntime}
                  onOpenCases={() => setPage("cases")}
                />
              </Suspense>
            )}
            {activeProject && (
              <div hidden={page !== "diff"}>
                <SignalTableDiffPanel
                  key={activeProject.id}
                  project={activeProject}
                  template={t}
                  projectSignals={catalog.signals}
                  projectTable={catalog.table}
                />
              </div>
            )}
            {activeProject && (
              <div hidden={page !== "nifi"}>
                <NifiDecoder
                  key={activeProject.id}
                  projectId={activeProject.id}
                  projectName={activeProject.name}
                  projectSignals={catalog.signals}
                />
              </div>
            )}
            <div hidden={page !== "tools"}>
              <EncodingTools />
            </div>
            {page === "history" && (
              <SendHistoryPanel
                recording={recording}
                entries={sendHistory.entries.filter(
                  (e) => e.projectId === activeProjectId,
                )}
                warning={sendHistory.warning}
                clear={() => sendHistory.clear(activeProjectId ?? "")}
                exportEntry={(entry) =>
                  void exportData(`sendp-history-${entry.time}.json`, entry)
                }
                restore={(entry) =>
                  void action(async () => {
                    const p = entry.payload?.packet.generators?.length
                      ? undefined
                      : entry.payload;
                    if (ws.connections.some((c) => c.id === entry.connectionId))
                      setWs((w) => ({
                        ...w,
                        activeConnection: entry.connectionId,
                      }));
                    if (p) {
                      setMode(p.mode);
                      setRaw(p.value);
                      setEncoding(p.encoding);
                      setEscape(p.escape);
                      setSuffix(p.suffix);
                      if (p.mode === "builder") {
                        if (ws.templates.length >= 100)
                          throw new Error(
                            tr("模板数量已达上限，请先清理模板。"),
                          );
                        const restored: Template = {
                          id: uid(),
                          name: `历史报文 ${time(entry.time)}`,
                          description: "从实际发送历史恢复配置",
                          profile: entry.profile,
                          pmaHeaderRevision: entry.pmaHeaderRevision,
                          signalTable: entry.signalTable,
                          fields: structuredClone(p.packet.fields),
                          variables: structuredClone(p.packet.variables),
                        };
                        setWs((w) => ({
                          ...w,
                          templates: [...w.templates, restored],
                          activeTemplate: restored.id,
                          projects: w.projects?.map((p) =>
                            p.id === activeProjectId
                              ? {
                                  ...p,
                                  templateId: restored.id,
                                  configured: false,
                                }
                              : p,
                          ),
                        }));
                      }
                      setPage("workbench", true);
                    } else {
                      setMode("hex");
                      setRaw(hex(originalHistoryBytes(entry)));
                      setSuffix("");
                      setEscape(false);
                      setPage("workbench", true);
                    }
                  })
                }
              />
            )}
            <footer className="app-footer">
              <span>{tr("SendP · 让协议调试清晰可见")}</span>
              <span>Rust + Tauri 2</span>
            </footer>
          </div>
        </main>
        <input
          ref={importInput}
          className="hidden"
          type="file"
          accept=".json"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) importData(file);
            e.target.value = "";
          }}
        />
        <input
          ref={rawInput}
          className="hidden"
          type="file"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) action(() => readFile(file, setRaw));
            e.target.value = "";
          }}
        />
        <input
          ref={fieldInput}
          className="hidden"
          type="file"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file)
              action(() =>
                readFile(file, (value) => {
                  if (!activeField) return;
                  const patch = fieldValuePatch(
                    activeField,
                    t.variables,
                    value,
                  );
                  if (patch.variables)
                    updateTemplate({ variables: patch.variables });
                  else updateField({ value: patch.value });
                }),
              );
            e.target.value = "";
          }}
        />
        {modal && (
          <div className="modal-backdrop" onClick={() => setModal(null)}>
            <section
              className="modal"
              role="dialog"
              aria-modal="true"
              aria-label={tr("使用说明")}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="panel-heading">
                <h2>{tr("开始使用 SendP")}</h2>
                <button
                  className="icon-btn"
                  aria-label={tr("关闭弹窗")}
                  onClick={() => setModal(null)}
                >
                  <X size={18} />
                </button>
              </div>
              <div className="modal-body help-content">
                <p>
                  {tr(
                    "1. 在项目配置中添加 TCP 客户端、TCP 服务端或 UDP 地址。",
                  )}
                </p>
                <p>
                  {tr(
                    "2. 在结构化编辑器添加字段，设置值、编码、长度和校验范围。选择字节可定位字段。",
                  )}
                </p>
                <p>
                  {tr(
                    "3. 在字段属性中填写默认值，设置“用例变量名”后可在发送用例中单独覆盖。 序号由后端维护，每次构造动态字段。",
                  )}
                </p>
                <p>
                  {tr(
                    "4. 进入发送控制台，创建用例、选择信号和地址，再设置间隔与次数。0 次代表持续，停止按钮随时可用。",
                  )}
                </p>
                <p>
                  {tr(
                    "5. 打开用例顶部的「多列车模拟」，填写车号范围（如 0001-0030）和错峰间隔。使用模板车号变量或指定文本字段，TCP 客户端或 UDP 地址的本地端口设为 0。",
                  )}
                </p>
                <p>
                  {tr(
                    "6. 在「故障场景」中加入信号，设置各阶段的时长和目标值。点击「预览各阶段」可在本机检查组包结果。单轮场景结束后自动停止。",
                  )}
                </p>
                <p>
                  {tr(
                    "7. 如需定时发送，设置本机启动日期、时间，可选自动停止和每天重复。保存后再点击「启用定时」。请保持应用运行和电脑唤醒，重新打开应用需再次启用。",
                  )}
                </p>
                <p>
                  {tr(
                    "8. 在运行事件查看任务状态，在发送历史按车号核对实际写入的内容。发送成功表示本地网络写入成功。",
                  )}
                </p>
                <p>
                  {tr(
                    "模板及连接配置自动保存到本机。日志仅保留在当前会话，发送历史有界保存在本地；可导出 JSON 归档。正在运行的任务使用启动时的报文快照。",
                  )}
                </p>
                <p>
                  {tr(
                    "详细协议规则、字段 JSON 示例和开发方式见项目 docs 目录。",
                  )}
                </p>
                <div className="mcp-help">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <h3>{tr("MCP 服务（供 AI 工具调用）")}</h3>
                    {mcpInfo && <span>{mcpLabel}</span>}
                  </div>
                  {mcpError && <p role="alert">{mcpError}</p>}
                  {mcpInfo?.enabled ? (
                    <>
                      <p>
                        {tr(
                          "允许已配置的 AI 工具读写本机工作区。关闭后，已有连接的后续调用也会被拒绝。",
                        )}
                      </p>
                      <p>
                        {tr("工作区文件：")}
                        <code>{mcpInfo.workspaceFile}</code>
                      </p>
                      <p>
                        {tr(
                          "先创建项目，再配置通信地址和动态报文，最后查询信号并创建用例。修改配置后请在桌面端完成检查。",
                        )}
                      </p>
                      <code>
                        create_project → configure_connection → configure_packet
                        → list_case_signals → create_case
                      </code>
                      <p>
                        {tr(
                          "创建用例示例：将项目名和信号键换成查询结果中的实际值。默认使用首个通信地址，次数为 0 时持续发送。",
                        )}
                      </p>
                      <pre>
                        {JSON.stringify(
                          {
                            name: "create_case",
                            arguments: {
                              project: "Demo",
                              name: "Speed test",
                              intervalMs: 500,
                              count: 10,
                              signals: { "field:speed": "42" },
                            },
                          },
                          null,
                          2,
                        )}
                      </pre>
                      <p>
                        {tr(
                          "用 set_case_signals 修改信号值，传 null 可取消勾选。用 update_case 调整名称、地址、间隔或次数。保存后在控制台手动启动。",
                        )}
                      </p>
                      <p>
                        {tr(
                          "command 根据本机 SendP 的实际位置生成。请先安装再复制配置。移动应用或更改安装路径后，请重新复制并更新 AI 客户端配置。",
                        )}
                      </p>
                      <pre>
                        {JSON.stringify(mcpInfo.configExample, null, 2)}
                      </pre>
                    </>
                  ) : mcpInfo ? (
                    <p>
                      {tr(
                        "点击顶部版本更新按钮旁的插头图标开启 MCP，允许 AI 工具读取和修改项目及发送用例。",
                      )}
                    </p>
                  ) : native ? (
                    !mcpError && <p>{tr("正在读取 MCP 设置…")}</p>
                  ) : (
                    <p>
                      {tr(
                        "在桌面应用中使用时，这里会显示可执行文件路径和 MCP 客户端配置示例。",
                      )}
                    </p>
                  )}
                </div>
              </div>
            </section>
          </div>
        )}
      </div>
    </>
  );
}
