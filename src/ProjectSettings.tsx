import { translate as tr } from "./language";
import { kafkaPassword, setKafkaPassword } from "./kafkaCredentials";
import { useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import ProjectDeleteButton from "./ProjectDeleteButton";
import type { Dispatch, SetStateAction } from "react";
import {
  ArrowRight,
  Braces,
  Check,
  Circle,
  Network,
  PlugZap,
  Plus,
  Settings2,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import type { Connection, Workspace } from "./types";
import { newConnection } from "./types";
import type { Project } from "./projectModel";
import { caseConnectionIds } from "./projectModel";
import {
  connectionaddressSummary,
  connectionIssue,
  projectReadiness,
} from "./projectWorkflow";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export type SettingsPage = "project" | "connections" | "review";
export default function ProjectSettings({
  ws,
  project,
  page,
  setWs,
  lockedIds,
  onPacket,
  onAddresses,
  onReview,
  onEnter,
  busy,
  error,
  onDelete,
  deleteLocked,
}: {
  ws: Workspace;
  project: Project;
  page: SettingsPage;
  setWs: Dispatch<SetStateAction<Workspace>>;
  lockedIds: Set<string>;
  onPacket: () => void;
  onAddresses: () => void;
  onReview: () => void;
  onEnter: () => void;
  busy: boolean;
  error: string;
  onDelete: (project: Project) => void;
  deleteLocked: boolean;
}) {
  const [editing, setEditing] = useState(ws.activeConnection);
  const [message, setMessage] = useState("");
  const [testState, setTestState] = useState<{
    id: string;
    status: "testing" | "ok" | "error";
    message: string;
  } | null>(null);
  const addresses = ws.connections.filter((c) =>
    project.connectionIds.includes(c.id),
  );
  const connection = addresses.find((c) => c.id === editing) ?? addresses[0];
  const readiness = projectReadiness(ws, project);
  const template = ws.templates.find((t) => t.id === project.templateId);
  function updateProject(patch: Partial<Project>) {
    setWs((old) => ({
      ...old,
      projects: old.projects?.map((p) =>
        p.id === project.id ? { ...p, ...patch, configured: false } : p,
      ),
    }));
  }
  function updateConnection(patch: Partial<Connection>) {
    if (!connection || lockedIds.has(connection.id)) return;
    setTestState(null);
    setWs((old) => ({
      ...old,
      connections: old.connections.map((c) =>
        c.id === connection.id ? { ...c, ...patch } : c,
      ),
      projects: old.projects?.map((p) =>
        p.connectionIds.includes(connection.id)
          ? { ...p, configured: false }
          : p,
      ),
    }));
  }
  function addAddress() {
    if (ws.connections.length >= 100) {
      setMessage(tr("通信地址已达到 100 个上限。"));
      return;
    }
    const next = newConnection();
    next.name = `通信地址 ${addresses.length + 1}`;
    setWs((old) => ({
      ...old,
      connections: [...old.connections, next],
      activeConnection: next.id,
      projects: old.projects?.map((p) =>
        p.id === project.id
          ? {
              ...p,
              configured: false,
              connectionIds: [...p.connectionIds, next.id],
            }
          : p,
      ),
    }));
    setEditing(next.id);
    setTestState(null);
  }
  async function testConnection() {
    if (!connection) return;
    const issue = connectionIssue(connection);
    if (issue) {
      setTestState({
        id: connection.id,
        status: "error",
        message: issue,
      });
      return;
    }
    if (!isTauri()) {
      setTestState({
        id: connection.id,
        status: "error",
        message: tr("连接测试需要在桌面端中使用。"),
      });
      return;
    }
    const id = connection.id;
    setTestState({ id, status: "testing", message: tr("正在测试连接…") });
    try {
      const result = await invoke<string>("test_connection", {
        config: {
          ...connection,
          ...(connection.protocol === "kafka" &&
          connection.kafkaSecurityProtocol === "SASL_PLAINTEXT"
            ? { kafkaPassword: kafkaPassword(connection) }
            : {}),
        },
      });
      setTestState({ id, status: "ok", message: result });
    } catch (error) {
      setTestState({
        id,
        status: "error",
        message: String(error),
      });
    }
  }
  const steps = [
    {
      name: tr("项目资料"),
      valid: readiness.project,
      detail: project.name || tr("填写项目名称"),
      icon: Settings2,
      click: undefined,
    },
    {
      name: tr("通信地址"),
      valid: readiness.addresses,
      detail: `${addresses.length}${tr(" 个地址，可在用例中多选")}`,
      icon: Network,
      click: onAddresses,
    },
    {
      name: tr("动态报文"),
      valid: readiness.packet,
      detail:
        addresses.length > 0 &&
        addresses.every((c) => c.protocol === "websocket")
          ? tr("JSON 内容在发送用例中配置，无需 HEX 报文字段")
          : addresses.length > 0 &&
              addresses.every((c) => c.protocol === "kafka")
            ? template?.signalTable
              ? `${template.signalTable.sourceFile} · ${template.signalTable.signalCount}${tr(" 个全量表信号（Kafka JSON 直发）")}`
              : template?.profile === "pma8t-v08"
                ? `${template.name} · 全量表信号（Kafka JSON 直发）`
                : tr("导入全量信号表后直接按 JSON 发送至 Kafka")
            : template
              ? `${template.name} · ${template.fields.length}${tr(" 个顶层字段")}`
              : tr("尚未配置报文"),
      icon: Braces,
      click: onPacket,
    },
  ];
  return (
    <div className="project-settings-page">
      {(message || error) && (
        <div className="console-error" role="alert">
          {message || error}
          <Button variant="ghost" size="sm" onClick={() => setMessage("")}>
            {tr("关闭")}
          </Button>
        </div>
      )}
      {page === "project" && (
        <>
          <div className="setup-intro panel">
            <span className="setup-intro-icon">
              <Settings2 size={30} />
            </span>
            <div>
              <h2>{tr("先定义连接，再构造报文")}</h2>
              <p>
                {tr(
                  "项目配置决定发往哪里、字节如何生成。用例负责挑选信号和发送节奏。",
                )}
              </p>
            </div>
            <span className="setup-badge">{tr("配置自动保存")}</span>
          </div>
          <section className="panel settings-section">
            <div className="panel-heading">
              <h2>{tr("项目资料")}</h2>
              <span className="subtle">{tr("当前项目专属配置")}</span>
            </div>
            <div className="settings-body">
              <div className="console-form-grid">
                <label>
                  {tr("项目名称")}
                  <Input
                    aria-label={tr("项目名称")}
                    maxLength={120}
                    value={project.name}
                    onChange={(e) => updateProject({ name: e.target.value })}
                  />
                </label>
                <label>
                  {tr("项目说明")}
                  <Input
                    aria-label={tr("项目说明")}
                    value={project.description}
                    onChange={(e) =>
                      updateProject({ description: e.target.value })
                    }
                    placeholder={tr("填写设备、环境或联调目的")}
                  />
                </label>
              </div>
              <label className="train-roster">
                {tr("项目列车清单")}
                <Input
                  key={project.id}
                  aria-label={tr("项目列车清单")}
                  defaultValue={(project.trainNumbers ?? []).join(", ")}
                  placeholder={tr("例如：1, 2, 3, 4, 12")}
                  onBlur={(e) => {
                    const trainNumbers = e.target.value
                      .split(/[,，、;；\s]+/)
                      .filter(Boolean);
                    if (trainNumbers.some((n) => !/^\d{1,4}$/.test(n))) {
                      setMessage(tr("列车清单中每个编号须为 1–4 位数字。"));
                      return;
                    }
                    updateProject({ trainNumbers: [...new Set(trainNumbers)] });
                  }}
                />
                <small>
                  {tr(
                    "用逗号或空格分隔列车编号，用例可选择清单中的车辆，也可手动输入。每个编号为 1–4 位数字。",
                  )}
                </small>
              </label>
              <div className="settings-foot">
                <span>{tr("下一步：添加一个或多个通信地址。")}</span>
                <Button onClick={onAddresses}>
                  {tr("配置通信地址")}
                  <ArrowRight size={15} />
                </Button>
              </div>
            </div>
          </section>
          <div className="setup-route-list">
            {steps.slice(1).map((step) => (
              <button
                className="panel"
                key={tr(step.name)}
                onClick={step.click}
              >
                <step.icon size={24} />
                <div>
                  <strong>{tr(step.name)}</strong>
                  <span>{step.detail}</span>
                </div>
                {step.valid ? <Check size={18} /> : <ArrowRight size={18} />}
              </button>
            ))}
          </div>
          <details className="project-danger">
            <summary>{tr("项目管理")}</summary>
            <p>
              {deleteLocked
                ? tr("请先停止当前项目正在运行的用例，再删除项目。")
                : tr(
                    "删除项目会同时移除其用例与发送历史，请提前导出需要保留的工作区。",
                  )}
            </p>
            <ProjectDeleteButton
              project={project}
              onDelete={onDelete}
              disabled={deleteLocked}
            />
          </details>
        </>
      )}
      {page === "connections" && (
        <>
          <div className="settings-address-layout">
            <section className="panel address-list">
              <div className="panel-heading">
                <h2>{tr("通信地址")}</h2>
                <Button
                  variant="outline"
                  size="sm"
                  aria-label={tr("添加通信地址")}
                  onClick={addAddress}
                >
                  <Plus size={15} />
                  {tr("添加")}
                </Button>
              </div>
              {addresses.map((c, index) => (
                <button
                  key={c.id}
                  className={`address-card ${connection?.id === c.id ? "selected" : ""}`}
                  onClick={() => {
                    setEditing(c.id);
                    setTestState(null);
                    setWs((old) => ({ ...old, activeConnection: c.id }));
                  }}
                >
                  <span className="address-order">
                    {String(index + 1).padStart(2, "0")}
                  </span>
                  <span>
                    <strong>{c.name || tr("未命名地址")}</strong>
                    <small>{connectionaddressSummary(c)}</small>
                  </span>
                  <span className="protocol-tag">
                    {c.protocol === "websocket"
                      ? "WS"
                      : c.protocol === "kafka"
                        ? "KAFKA"
                        : c.protocol === "udp"
                          ? "UDP"
                          : "TCP"}
                  </span>
                </button>
              ))}
              {!addresses.length && (
                <div className="console-empty">
                  <Network size={26} />
                  <p>{tr("添加项目的第一个通信地址。")}</p>
                  <Button onClick={addAddress}>{tr("添加地址")}</Button>
                </div>
              )}
              <p className="address-list-hint">
                {tr(
                  "用例可同时选择多个地址。每个地址分别建立连接并记录发送状态。",
                )}
              </p>
            </section>
            {connection ? (
              <section className="panel address-editor">
                <div className="panel-heading">
                  <h2>{connection.name || tr("通信地址")}</h2>
                  <span className="setup-badge">
                    {lockedIds.has(connection.id)
                      ? tr("运行中，配置已锁定")
                      : connectionIssue(connection)
                        ? tr("待完善")
                        : tr("已填写")}
                  </span>
                </div>
                <fieldset disabled={lockedIds.has(connection.id)}>
                  <div className="console-form-grid">
                    <label>
                      {tr("地址名称")}
                      <Input
                        aria-label={tr("地址名称")}
                        value={connection.name}
                        onChange={(e) =>
                          updateConnection({ name: e.target.value })
                        }
                      />
                    </label>
                    <label>
                      {tr("通信协议")}
                      <Select
                        value={connection.protocol}
                        onValueChange={(value) =>
                          updateConnection({
                            protocol: value,
                            ...(value === "websocket"
                              ? {
                                  websocketUrl:
                                    connection.websocketUrl ||
                                    "ws://127.0.0.1:8080",
                                  transmitFormat: "raw" as const,
                                  replies: [],
                                }
                              : value === "kafka"
                                ? {
                                    kafkaBrokers:
                                      connection.kafkaBrokers ||
                                      `${connection.host || "127.0.0.1"}:${connection.port && connection.port !== 9000 ? connection.port : 9092}`,
                                    kafkaTopic: connection.kafkaTopic || "",
                                    transmitFormat: "raw" as const,
                                    replies: [],
                                  }
                                : {}),
                          })
                        }
                      >
                        <SelectTrigger
                          aria-label={tr("通信协议")}
                          className="w-full"
                        >
                          {connection.protocol === "tcp-client"
                            ? tr("TCP 客户端")
                            : connection.protocol === "tcp-server"
                              ? tr("TCP 服务端")
                              : connection.protocol === "websocket"
                                ? tr("WebSocket 客户端")
                                : connection.protocol === "kafka"
                                  ? tr("Kafka 生产者")
                                  : "UDP"}
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="tcp-client">
                            {tr("TCP 客户端")}
                          </SelectItem>
                          <SelectItem value="tcp-server">
                            {tr("TCP 服务端")}
                          </SelectItem>
                          <SelectItem value="udp">UDP</SelectItem>
                          <SelectItem value="websocket">
                            {tr("WebSocket 客户端")}
                          </SelectItem>
                          <SelectItem value="kafka">
                            {tr("Kafka 生产者")}
                          </SelectItem>
                        </SelectContent>
                      </Select>
                    </label>
                    {connection.protocol === "kafka" && (
                      <>
                        <label className="col-span-full">
                          {tr("Kafka 地址（Broker）")}
                          <Input
                            aria-label={tr("Kafka 地址")}
                            value={connection.kafkaBrokers ?? ""}
                            onChange={(e) =>
                              updateConnection({ kafkaBrokers: e.target.value })
                            }
                            placeholder={tr(
                              "127.0.0.1:9092（集群多节点用逗号分隔，如 10.0.0.1:9092, 10.0.0.2:9092）",
                            )}
                          />
                        </label>
                        <label>
                          {tr("认证方式")}
                          <Select
                            value={
                              connection.kafkaSecurityProtocol ?? "PLAINTEXT"
                            }
                            onValueChange={(v) => {
                              void setKafkaPassword(connection, "").catch((e) =>
                                setMessage(tr("系统凭据库：") + String(e)),
                              );
                              updateConnection({
                                kafkaSecurityProtocol:
                                  v as Connection["kafkaSecurityProtocol"],
                              });
                            }}
                          >
                            <SelectTrigger aria-label={tr("Kafka 认证方式")}>
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="PLAINTEXT">
                                {tr("无需认证（PLAINTEXT）")}
                              </SelectItem>
                              <SelectItem value="SASL_PLAINTEXT">
                                {tr("用户名和密码（SASL_PLAINTEXT / PLAIN）")}
                              </SelectItem>
                            </SelectContent>
                          </Select>
                        </label>
                        {connection.kafkaSecurityProtocol ===
                          "SASL_PLAINTEXT" && (
                          <>
                            <label>
                              {tr("Kafka 用户名")}
                              <Input
                                autoComplete="off"
                                value={connection.kafkaUsername ?? ""}
                                onChange={(e) => {
                                  void setKafkaPassword(connection, "").catch(
                                    (e) =>
                                      setMessage(
                                        tr("系统凭据库：") + String(e),
                                      ),
                                  );
                                  updateConnection({
                                    kafkaUsername: e.target.value,
                                  });
                                }}
                              />
                            </label>
                            <label>
                              {tr("Kafka 密码")}
                              <Input
                                type="password"
                                autoComplete="new-password"
                                value={kafkaPassword(connection)}
                                onChange={(e) => {
                                  void setKafkaPassword(
                                    connection,
                                    e.target.value,
                                  ).catch((e) =>
                                    setMessage(
                                      tr("保存 Kafka 密码失败：") + String(e),
                                    ),
                                  );
                                  updateConnection({});
                                }}
                              />
                              <small>
                                {tr(
                                  "密码保存到本机系统凭据库。此模式通过明文连接认证。",
                                )}
                              </small>
                            </label>
                          </>
                        )}
                        <label>
                          Kafka Topic
                          <Input
                            aria-label="Kafka Topic"
                            value={connection.kafkaTopic ?? ""}
                            onChange={(e) =>
                              updateConnection({
                                kafkaTopic: e.target.value.trim(),
                              })
                            }
                            placeholder={tr("例如：train-full-signals")}
                          />
                        </label>
                        <label>
                          {tr("项目标识 p_id（可选）")}
                          <Input
                            aria-label={tr("Kafka 项目标识")}
                            value={connection.kafkaProjectId ?? ""}
                            onChange={(e) =>
                              updateConnection({
                                kafkaProjectId: e.target.value,
                              })
                            }
                            placeholder={tr("留空自动取全量表项目号（如 A8S）")}
                          />
                        </label>
                      </>
                    )}
                    {connection.protocol === "websocket" && (
                      <label className="col-span-full">
                        WebSocket URL
                        <Input
                          aria-label="WebSocket URL"
                          value={connection.websocketUrl ?? ""}
                          onChange={(e) =>
                            updateConnection({ websocketUrl: e.target.value })
                          }
                          placeholder={tr(
                            "ws://127.0.0.1:8080/path 或 wss://example.com/path",
                          )}
                        />
                        <small>
                          {tr(
                            "JSON 内容在发送用例中填写，以 UTF-8 文本消息发送，无需配置 HEX 报文字段。",
                          )}
                        </small>
                      </label>
                    )}
                    {connection.protocol !== "websocket" &&
                      connection.protocol !== "kafka" && (
                        <label>
                          {tr("发送封装")}
                          <Select
                            value={connection.transmitFormat ?? "raw"}
                            onValueChange={(value) =>
                              updateConnection({
                                transmitFormat:
                                  value as Connection["transmitFormat"],
                              })
                            }
                          >
                            <SelectTrigger
                              aria-label={tr("发送封装")}
                              className="w-full"
                            >
                              {(connection.transmitFormat ?? "raw") === "raw"
                                ? tr("原始字节")
                                : tr("NiFi · Base64 单行 + LF")}
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="raw">
                                {tr("原始字节")}
                              </SelectItem>
                              <SelectItem value="base64-line">
                                {tr("NiFi · Base64 单行 + LF")}
                              </SelectItem>
                            </SelectContent>
                          </Select>
                        </label>
                      )}
                    {connection.protocol !== "websocket" &&
                      connection.protocol !== "kafka" &&
                      connection.protocol !== "tcp-server" && (
                        <>
                          <label>
                            {tr("目标主机")}
                            <Input
                              aria-label={tr("目标主机")}
                              value={connection.host}
                              onChange={(e) =>
                                updateConnection({ host: e.target.value })
                              }
                              placeholder={tr("127.0.0.1 或域名")}
                            />
                          </label>
                          <label>
                            {tr("目标端口")}
                            <Input
                              aria-label={tr("目标端口")}
                              type="number"
                              min="1"
                              max="65535"
                              value={connection.port}
                              onChange={(e) =>
                                updateConnection({
                                  port: Number(e.target.value),
                                })
                              }
                            />
                          </label>
                        </>
                      )}
                    {connection.protocol !== "websocket" &&
                      connection.protocol !== "kafka" && (
                        <>
                          <label>
                            {tr("本地绑定 IP")}
                            <Input
                              aria-label={tr("本地绑定 IP")}
                              value={connection.localHost}
                              onChange={(e) =>
                                updateConnection({ localHost: e.target.value })
                              }
                            />
                          </label>
                          <label>
                            {connection.protocol === "tcp-server"
                              ? tr("监听端口")
                              : tr("本地端口（0 为自动）")}
                            <Input
                              aria-label={tr("本地端口")}
                              type="number"
                              min="0"
                              max="65535"
                              value={connection.localPort}
                              onChange={(e) =>
                                updateConnection({
                                  localPort: Number(e.target.value),
                                })
                              }
                            />
                          </label>
                        </>
                      )}
                    <label>
                      {connection.protocol === "websocket"
                        ? tr("连接 / 写入 / 最后响应超时（毫秒）")
                        : connection.protocol === "kafka"
                          ? tr("连接 / 发送确认超时（毫秒）")
                          : tr("连接 / 写入超时（毫秒）")}
                      <Input
                        aria-label={tr("连接超时")}
                        type="number"
                        min="100"
                        max="120000"
                        value={connection.timeoutMs}
                        onChange={(e) =>
                          updateConnection({
                            timeoutMs: Number(e.target.value),
                          })
                        }
                      />
                    </label>
                  </div>
                  {connection.transmitFormat === "base64-line" && (
                    <p className="help-text" role="status">
                      {tr(
                        "完整报文先编码为单行 Base64，再追加一个 LF。NiFi 使用 ListenTCP → EncodeContent（Mode=Decode，Encoding=Base64）后再进入原解析流程。预览和信号图显示原始报文，通信日志及流量统计显示编码后的网络字节。内置 PMA8T 默认整帧 13944 B，封装后为 18593 B。",
                      )}
                    </p>
                  )}
                  {connection.protocol === "kafka" && (
                    <p className="help-text" role="status">
                      {tr(
                        "发送用例选择此地址后，将按设定的发送间隔（如 500 ms）向 Topic 直接发送全量表 JSON 数据（包含 packKey、signals、time、train_id、p_id）；未勾选信号自动使用全量表默认值。",
                      )}
                    </p>
                  )}
                  <div className="row address-options">
                    {(connection.protocol === "tcp-client" ||
                      connection.protocol === "websocket" ||
                      connection.protocol === "kafka") && (
                      <label className="check-label">
                        <input
                          type="checkbox"
                          checked={connection.reconnect}
                          onChange={(e) =>
                            updateConnection({ reconnect: e.target.checked })
                          }
                        />
                        {tr("连接前自动重试")}
                      </label>
                    )}
                    {(connection.protocol === "tcp-client" ||
                      connection.protocol === "tcp-server") && (
                      <label className="check-label">
                        <input
                          type="checkbox"
                          checked={connection.keepAlive}
                          onChange={(e) =>
                            updateConnection({ keepAlive: e.target.checked })
                          }
                        />
                        {tr("TCP 保活")}
                      </label>
                    )}
                  </div>
                  {(connection.protocol === "tcp-client" ||
                    connection.protocol === "tcp-server") && (
                    <details className="address-advanced">
                      <summary>{tr("接收分帧")}</summary>
                      <label>
                        {tr("分帧模式")}
                        <Select
                          value={connection.framing.mode}
                          onValueChange={(value) =>
                            updateConnection({
                              framing: {
                                ...connection.framing,
                                mode: value,
                              },
                            })
                          }
                        >
                          <SelectTrigger
                            aria-label={tr("接收分帧")}
                            className="w-full"
                          >
                            {connection.framing.mode === "raw"
                              ? tr("原始数据块")
                              : connection.framing.mode === "delimiter"
                                ? tr("分隔符")
                                : connection.framing.mode === "fixed"
                                  ? tr("固定长度")
                                  : tr("长度字段")}
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="raw">
                              {tr("原始数据块")}
                            </SelectItem>
                            <SelectItem value="delimiter">
                              {tr("分隔符")}
                            </SelectItem>
                            <SelectItem value="fixed">
                              {tr("固定长度")}
                            </SelectItem>
                            <SelectItem value="length">
                              {tr("长度字段")}
                            </SelectItem>
                          </SelectContent>
                        </Select>
                      </label>
                      {connection.framing.mode === "delimiter" && (
                        <label>
                          {tr("分隔符 HEX")}
                          <Input
                            value={connection.framing.delimiter}
                            onChange={(e) =>
                              updateConnection({
                                framing: {
                                  ...connection.framing,
                                  delimiter: e.target.value,
                                },
                              })
                            }
                          />
                        </label>
                      )}
                      {connection.framing.mode === "fixed" && (
                        <label>
                          {tr("完整帧字节数")}
                          <Input
                            type="number"
                            value={connection.framing.fixed}
                            onChange={(e) =>
                              updateConnection({
                                framing: {
                                  ...connection.framing,
                                  fixed: Number(e.target.value),
                                },
                              })
                            }
                          />
                        </label>
                      )}
                      {connection.framing.mode === "length" && (
                        <div className="console-form-grid">
                          {(
                            [
                              ["offset", tr("字段偏移")],
                              ["width", tr("字段宽度（1 / 2 / 4）")],
                              ["adjustment", tr("长度修正")],
                            ] as const
                          ).map(([key, label]) => (
                            <label key={key}>
                              {tr(label)}
                              <Input
                                type="number"
                                value={connection.framing[key]}
                                onChange={(e) =>
                                  updateConnection({
                                    framing: {
                                      ...connection.framing,
                                      [key]: Number(e.target.value),
                                    },
                                  })
                                }
                              />
                            </label>
                          ))}
                          <label>
                            {tr("字节序")}
                            <Select
                              value={connection.framing.endian}
                              onValueChange={(value) =>
                                updateConnection({
                                  framing: {
                                    ...connection.framing,
                                    endian: value,
                                  },
                                })
                              }
                            >
                              <SelectTrigger className="w-full">
                                {connection.framing.endian === "be"
                                  ? tr("大端")
                                  : tr("小端")}
                              </SelectTrigger>
                              <SelectContent>
                                <SelectItem value="be">{tr("大端")}</SelectItem>
                                <SelectItem value="le">{tr("小端")}</SelectItem>
                              </SelectContent>
                            </Select>
                          </label>
                        </div>
                      )}
                    </details>
                  )}
                  {connection.protocol !== "websocket" &&
                    connection.protocol !== "kafka" && (
                      <details className="address-advanced">
                        <summary>
                          {tr("自动回复规则（")}
                          {connection.replies.length}）
                        </summary>
                        {connection.replies.map((rule, index) => (
                          <div className="reply-rule" key={index}>
                            <label>
                              {tr("包含 HEX")}
                              <Input
                                value={rule.contains}
                                onChange={(e) =>
                                  updateConnection({
                                    replies: connection.replies.map((r, i) =>
                                      i === index
                                        ? { ...r, contains: e.target.value }
                                        : r,
                                    ),
                                  })
                                }
                              />
                            </label>
                            <label>
                              {tr("回复 HEX")}
                              <Input
                                value={rule.reply}
                                onChange={(e) =>
                                  updateConnection({
                                    replies: connection.replies.map((r, i) =>
                                      i === index
                                        ? { ...r, reply: e.target.value }
                                        : r,
                                    ),
                                  })
                                }
                              />
                            </label>
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              aria-label={tr("移除回复规则")}
                              onClick={() =>
                                updateConnection({
                                  replies: connection.replies.filter(
                                    (_, i) => i !== index,
                                  ),
                                })
                              }
                            >
                              <Trash2 size={13} />
                            </Button>
                          </div>
                        ))}
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() =>
                            updateConnection({
                              replies: [
                                ...connection.replies,
                                { contains: "AA", reply: "BB" },
                              ],
                            })
                          }
                        >
                          {tr("添加回复规则")}
                        </Button>
                      </details>
                    )}
                  {connectionIssue(connection) && (
                    <p className="console-error">
                      {connectionIssue(connection)}
                    </p>
                  )}
                  <div className="connection-test-row">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={
                        lockedIds.has(connection.id) ||
                        (testState?.id === connection.id &&
                          testState.status === "testing")
                      }
                      onClick={() => void testConnection()}
                    >
                      <PlugZap size={14} />
                      {testState?.id === connection.id &&
                      testState.status === "testing"
                        ? tr("正在测试…")
                        : tr("测试连接")}
                    </Button>
                    {testState?.id === connection.id && (
                      <p
                        className={`connection-test-result ${testState.status === "ok" ? "ok" : "error"}`}
                        role="status"
                      >
                        {testState.message}
                      </p>
                    )}
                  </div>
                  <div className="settings-foot">
                    <Button
                      variant="outline"
                      className="text-destructive"
                      disabled={project.cases.some((c) =>
                        caseConnectionIds(c).includes(connection.id),
                      )}
                      title={tr("已被用例选择的地址需先在用例中取消选择")}
                      onClick={() => {
                        updateProject({
                          connectionIds: project.connectionIds.filter(
                            (id) => id !== connection.id,
                          ),
                        });
                        setEditing("");
                      }}
                    >
                      {tr("移除项目地址")}
                    </Button>
                    <Button onClick={onPacket}>
                      {tr("配置动态报文")}
                      <ArrowRight size={14} />
                    </Button>
                  </div>
                </fieldset>
              </section>
            ) : (
              <section className="panel address-placeholder">
                <Network size={42} />
                <h2>{tr("每个目标，一份清晰的配置")}</h2>
                <p>
                  {tr(
                    "支持 TCP 客户端、TCP 服务端、UDP、WebSocket 和 Kafka。添加后设置目标、端口或 Topic 等规则。",
                  )}
                </p>
              </section>
            )}
          </div>
        </>
      )}
      {page === "review" && (
        <section className="panel review-panel">
          <span className="review-icon">
            <ShieldCheck size={34} />
          </span>
          <h2>{tr("检查配置，准备发送")}</h2>
          <p>
            {tr("完成后进入控制台，创建用例并选择信号与一个或多个发送地址。")}
          </p>
          <div className="review-list">
            {steps.map((step) => (
              <button
                key={tr(step.name)}
                onClick={step.click}
                disabled={!step.click}
              >
                <step.icon size={21} />
                <span>
                  <strong>{tr(step.name)}</strong>
                  <small>{step.detail}</small>
                </span>
                {step.valid ? <Check size={19} /> : <Circle size={19} />}
              </button>
            ))}
          </div>
          {readiness.issues.length > 0 && (
            <ul className="review-issues">
              {readiness.issues.map((issue, i) => (
                <li key={i}>{issue}</li>
              ))}
            </ul>
          )}
          <p className="help-text">
            {tr(
              "检查配置格式与报文构造，不会主动连接目标。实际收发在控制台启动用例后执行。",
            )}
          </p>
          <Button
            className="enter-console"
            disabled={busy || readiness.issues.length > 0}
            onClick={onEnter}
          >
            {busy ? tr("正在校验报文…") : tr("保存配置，进入控制台")}
            <ArrowRight size={17} />
          </Button>
        </section>
      )}
      {page !== "review" && (
        <div className="settings-bottom">
          <span>
            <Check size={14} />
            {tr("更改已写入项目草稿")}
          </span>
          <Button variant="outline" onClick={onReview}>
            {tr("完成检查")}
            <ArrowRight size={14} />
          </Button>
        </div>
      )}
    </div>
  );
}
