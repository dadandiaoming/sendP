import { kafkaPassword } from "./kafkaCredentials";
import { newProject } from "./projectModel";
import type { Project } from "./projectModel";
import {
  initialWorkspace,
  newConnection,
  uid,
  validateTemplate,
  assertTemplateMode,
} from "./types";
import type { Connection, Template, Workspace } from "./types";
import { caseConnectionIds } from "./projectModel";

export const BLANK_TEMPLATE_ID = "__sendp_blank_template__";

export const EXCEL_TEMPLATE_ID = "__sendp_excel_template__";
export const PROJECT_PACKET_TEMPLATE_ID = "__sendp_project_packet_template__";

export function projectPacketSources(ws: Workspace) {
  return (ws.projects ?? []).flatMap((project) => {
    const template = ws.templates.find((t) => t.id === project.templateId);
    return template?.fields.length ? [{ project, template }] : [];
  });
}

export function projectTemplateOptions(_ws: Workspace) {
  return [
    {
      id: BLANK_TEMPLATE_ID,
      name: "空模板",
      description: "手工配置报文字段，不支持 Excel 信号表。",
    },
    {
      id: EXCEL_TEMPLATE_ID,
      name: "Excel 信号表模板",
      description: "需要上传 Excel 信号表，支持 Sheet 选择和列映射。",
    },
    {
      id: PROJECT_PACKET_TEMPLATE_ID,
      name: "复刻已有项目动态报文",
      description:
        "从已有项目复制字段、变量、动态时间、长度与校验规则及点表绑定，创建后独立编辑。",
    },
  ];
}

export function projectTemplateName(ws: Workspace, template: Template) {
  return (
    projectTemplateOptions(ws).find((option) => option.id === template.id)
      ?.name ?? template.name.replace(/(?:\s+副本)+$/, "")
  );
}

export function isolateProjectOwnership(source: Workspace): Workspace {
  const ws = {
    ...source,
    templates: [...source.templates],
    connections: [...source.connections],
  };
  const seenTemplates = new Set<string>();
  const seenConnections = new Set<string>();
  ws.projects = source.projects?.map((original) => {
    let templateId = original.templateId;
    const template = ws.templates.find((t) => t.id === templateId);
    if (
      seenTemplates.has(templateId) &&
      template &&
      ws.templates.length < 100
    ) {
      templateId = uid();
      ws.templates.push({
        ...structuredClone(template),
        id: templateId,
        name: `${original.name} · 报文构造`,
      });
    }
    seenTemplates.add(templateId);
    const replacements = new Map<string, string>();
    for (const id of original.connectionIds) {
      const connection = ws.connections.find((c) => c.id === id);
      if (
        seenConnections.has(id) &&
        connection &&
        ws.connections.length < 100
      ) {
        const copied = { ...structuredClone(connection), id: uid() };
        ws.connections.push(copied);
        replacements.set(id, copied.id);
      }
      seenConnections.add(replacements.get(id) ?? id);
    }
    return {
      ...original,
      templateId,
      connectionIds: original.connectionIds.map(
        (id) => replacements.get(id) ?? id,
      ),
      cases: original.cases.map((item) => {
        const ids = caseConnectionIds(item).map(
          (id) => replacements.get(id) ?? id,
        );
        return {
          ...item,
          connectionId: ids[0] ?? "",
          ...(item.connectionIds ? { connectionIds: ids } : {}),
        };
      }),
    };
  });
  return ws;
}

export function createProjectWorkspace(
  ws: Workspace,
  name: string,
  sourceId: string,
  sourceProjectId?: string,
) {
  if (!name.trim()) throw new Error("请填写项目名称。");
  if ((ws.projects?.length ?? 0) >= 100 || ws.templates.length >= 100)
    throw new Error("项目或报文构造已达到 100 个上限。");
  if (
    ![
      BLANK_TEMPLATE_ID,
      EXCEL_TEMPLATE_ID,
      PROJECT_PACKET_TEMPLATE_ID,
    ].includes(sourceId)
  )
    throw new Error("请选择有效的项目模板。");
  const projectSource =
    sourceId === PROJECT_PACKET_TEMPLATE_ID
      ? projectPacketSources(ws).find(
          ({ project }) => project.id === sourceProjectId,
        )
      : undefined;
  if (sourceId === PROJECT_PACKET_TEMPLATE_ID && !projectSource)
    throw new Error(
      "请选择已配置动态报文的来源项目，源项目可能已被删除或修改。",
    );
  if (projectSource) validateTemplate(projectSource.template);
  const source: Template = projectSource?.template ?? {
    id: sourceId,
    name: sourceId === BLANK_TEMPLATE_ID ? "空模板" : "Excel 信号表模板",
    mode: sourceId === BLANK_TEMPLATE_ID ? "manual" : "excel",
    description: "",
    fields: [],
    variables: {},
  };
  const template = {
    ...structuredClone(source),
    id: uid(),
    name: `${name.trim()} · 报文构造`,
  };
  const project: Project = {
    ...newProject(ws),
    name: name.trim(),
    templateId: template.id,
    connectionIds: [],
    configured: false,
  };
  return {
    project,
    workspace: {
      ...ws,
      templates: [...ws.templates, template],
      projects: [...(ws.projects ?? []), project],
      activeTemplate: template.id,
    },
  };
}

export function deleteProjectWorkspace(
  ws: Workspace,
  projectId: string,
): Workspace {
  const project = ws.projects?.find((p) => p.id === projectId);
  if (!project) throw new Error("该项目已不存在，请刷新项目列表。");
  const projects = ws.projects!.filter((p) => p.id !== projectId);
  let templates = ws.templates.filter(
    (t) =>
      t.id !== project.templateId ||
      projects.some((p) => p.templateId === t.id),
  );
  const connections = ws.connections.filter(
    (c) =>
      !project.connectionIds.includes(c.id) ||
      projects.some((p) => p.connectionIds.includes(c.id)),
  );
  // A workspace always needs a starting template and a valid active address,
  // even after its last project has been removed.
  if (!templates.length) templates = initialWorkspace().templates;
  if (!connections.length) connections.push(newConnection());
  return {
    ...ws,
    projects,
    templates,
    connections,
    activeTemplate: templates.some((t) => t.id === ws.activeTemplate)
      ? ws.activeTemplate
      : templates[0].id,
    activeConnection: connections.some((c) => c.id === ws.activeConnection)
      ? ws.activeConnection
      : connections[0].id,
  };
}
export function parseKafkaBrokerList(
  c: Pick<Connection, "kafkaBrokers" | "host" | "port">,
): {
  brokers: string[];
  error: string;
} {
  const raw = (c.kafkaBrokers ?? "").trim();
  const tokens = raw
    ? raw.split(/[,，;；\s]+/).filter(Boolean)
    : c.host.trim() && Number.isInteger(c.port) && c.port > 0
      ? [
          `${c.host.trim().includes(":") && !c.host.trim().startsWith("[") ? `[${c.host.trim()}]` : c.host.trim()}:${c.port}`,
        ]
      : [];
  if (!tokens.length)
    return {
      brokers: [],
      error: "请填写 Kafka 地址（如 127.0.0.1:9092，多个节点用逗号分隔）",
    };
  if (tokens.length > 64)
    return { brokers: [], error: "Kafka 集群地址最多填写 64 个节点" };
  const normalized: string[] = [];
  for (const token of tokens) {
    if (token.includes("://") || token.includes("/") || /\s/.test(token))
      return { brokers: [], error: `Kafka 地址须为 host:port 格式：${token}` };
    let host = "";
    let portText = "";
    if (token.startsWith("[")) {
      const idx = token.indexOf("]:");
      if (idx <= 1)
        return {
          brokers: [],
          error: `IPv6 Kafka 地址须为 [host]:port 格式：${token}`,
        };
      host = token.slice(0, idx + 1);
      portText = token.slice(idx + 2);
    } else {
      const idx = token.lastIndexOf(":");
      if (idx <= 0)
        return {
          brokers: [],
          error: `Kafka 地址须包含端口（如 127.0.0.1:9092）：${token}`,
        };
      host = token.slice(0, idx);
      portText = token.slice(idx + 1);
      if (host.includes(":"))
        return {
          brokers: [],
          error: `IPv6 Kafka 地址请加方括号，如 [${host}]:${portText}`,
        };
    }
    const port = Number(portText);
    if (
      !/^\d+$/.test(portText) ||
      !Number.isInteger(port) ||
      port < 1 ||
      port > 65535
    )
      return { brokers: [], error: `Kafka 端口须为 1–65535：${token}` };
    normalized.push(`${host}:${port}`);
  }
  return { brokers: normalized, error: "" };
}

export function kafkaTopicIssue(topic?: string): string {
  const value = (topic ?? "").trim();
  if (!value) return "请填写 Kafka Topic";
  if (
    value.length > 249 ||
    value === "." ||
    value === ".." ||
    !/^[A-Za-z0-9._-]+$/.test(value)
  )
    return "Kafka Topic 须为 1–249 位字母、数字、.、_ 或 -，且不能为 . 或 ..";
  return "";
}

export function connectionaddressSummary(c: Connection): string {
  if (c.protocol === "websocket") return c.websocketUrl || "未填写 URL";
  if (c.protocol === "kafka") {
    const brokers = (c.kafkaBrokers ?? "").trim() || `${c.host}:${c.port}`;
    return c.kafkaTopic ? `${brokers} · ${c.kafkaTopic}` : brokers;
  }
  if (c.protocol === "tcp-server") return `${c.localHost}:${c.localPort}`;
  return `${c.host}:${c.port}`;
}

export function connectionIssue(c: Connection): string {
  if (!c.name.trim()) return "地址名称不能为空";
  if (
    !["tcp-client", "tcp-server", "udp", "websocket", "kafka"].includes(
      c.protocol,
    )
  )
    return "请选择有效协议";
  if (c.protocol === "kafka") {
    const brokerCheck = parseKafkaBrokerList(c);
    if (brokerCheck.error) return brokerCheck.error;
    if (c.kafkaSecurityProtocol === "SASL_PLAINTEXT") {
      if (!c.kafkaUsername?.trim()) return "请输入 Kafka 用户名";
      if (!kafkaPassword(c)) return "请输入本次会话的 Kafka 密码";
    }
    const topicError = kafkaTopicIssue(c.kafkaTopic);
    if (topicError) return topicError;
    if (c.kafkaProjectId && c.kafkaProjectId.length > 64)
      return "项目标识 p_id 不能超过 64 个字符";
    if (c.transmitFormat && c.transmitFormat !== "raw")
      return "Kafka 不使用 Base64 单行封装";
    if (
      !Number.isInteger(c.timeoutMs) ||
      c.timeoutMs < 100 ||
      c.timeoutMs > 120000
    )
      return "超时须为 100–120000 ms";
    return "";
  }
  if (c.protocol === "websocket") {
    try {
      const url = new URL(c.websocketUrl ?? "");
      if (
        !["ws:", "wss:"].includes(url.protocol) ||
        !url.hostname ||
        url.hash ||
        url.username ||
        url.password
      )
        return "请填写完整的 ws:// 或 wss:// 地址，不包含用户名、密码或片段";
    } catch {
      return "请填写完整的 ws:// 或 wss:// 地址";
    }
    if (c.transmitFormat && c.transmitFormat !== "raw")
      return "WebSocket 不使用 Base64 单行封装";
    if (
      !Number.isInteger(c.timeoutMs) ||
      c.timeoutMs < 100 ||
      c.timeoutMs > 120000
    )
      return "超时须为 100–120000 ms";
    return "";
  }
  if (!c.localHost.trim()) return "请填写本地绑定 IP";
  if (!Number.isInteger(c.localPort) || c.localPort < 0 || c.localPort > 65535)
    return "本地端口须为 0–65535";
  if (
    c.protocol !== "tcp-server" &&
    (!c.host.trim() ||
      !Number.isInteger(c.port) ||
      c.port < 1 ||
      c.port > 65535)
  )
    return "请填写目标地址和 1–65535 的端口";
  if (
    !Number.isInteger(c.timeoutMs) ||
    c.timeoutMs < 100 ||
    c.timeoutMs > 120000
  )
    return "超时须为 100–120000 ms";
  if (!["raw", "delimiter", "fixed", "length"].includes(c.framing.mode))
    return "分帧模式无效";
  if (
    c.framing.mode === "fixed" &&
    (!Number.isInteger(c.framing.fixed) || c.framing.fixed < 1)
  )
    return "固定帧长须为正整数";
  if (c.framing.mode === "delimiter" && !c.framing.delimiter.trim())
    return "请填写分隔符";
  if (
    c.framing.mode === "length" &&
    (![1, 2, 4].includes(c.framing.width) ||
      !Number.isInteger(c.framing.offset) ||
      c.framing.offset < 0 ||
      !Number.isInteger(c.framing.adjustment))
  )
    return "请检查长度字段参数";
  return "";
}
export function projectReadiness(ws: Workspace, project: Project) {
  const name = project.name.trim() ? "" : "请填写项目名称";
  const connections = project.connectionIds.map((id) =>
    ws.connections.find((c) => c.id === id),
  );
  const addressIssues = !connections.length
    ? ["请至少配置一个通信地址"]
    : connections.flatMap((c) =>
        !c
          ? ["关联的通信地址已不存在"]
          : connectionIssue(c)
            ? [`${c.name || "未命名地址"}：${connectionIssue(c)}`]
            : [],
      );
  let packetIssue = "";
  const template = ws.templates.find((t) => t.id === project.templateId);
  const jsonOnly =
    connections.length > 0 &&
    connections.every(
      (c) => c?.protocol === "websocket" || c?.protocol === "kafka",
    );
  const hasBinaryConnection = connections.some(
    (c) => c && c.protocol !== "websocket" && c.protocol !== "kafka",
  );
  if (template?.mode === "excel" && !template.signalTable)
    packetIssue = "请先上传Excel信号表";
  else if (template?.signalTable?.fullTable && hasBinaryConnection)
    packetIssue =
      "当前点表按多包全量表（Kafka JSON）导入；若包含 TCP/UDP 地址，请按单包导入点表";
  else if (!template || (!jsonOnly && !template.fields.some((f) => f.enabled)))
    packetIssue = "请配置至少一个启用的报文字段";
  else {
    try {
      validateTemplate(template);
      assertTemplateMode(template, true);
    } catch (error) {
      packetIssue = String(error);
    }
  }
  return {
    project: !name,
    addresses: addressIssues.length === 0,
    packet: !packetIssue,
    issues: [
      ...(name ? [name] : []),
      ...addressIssues,
      ...(packetIssue ? [packetIssue] : []),
    ],
  };
}
