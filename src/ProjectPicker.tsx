import { translate as tr } from "./language";
import ThemeControl from "./ThemeControl";
import ProjectDeleteButton from "./ProjectDeleteButton";
import {
  projectTemplateOptions,
  projectPacketSources,
  PROJECT_PACKET_TEMPLATE_ID,
} from "./projectWorkflow";
import { useEffect, useState } from "react";
import {
  ArrowRight,
  Braces,
  FolderOpen,
  Network,
  Plus,
  Search,
  Settings2,
  Zap,
} from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import type { Workspace } from "./types";
import type { Project } from "./projectModel";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";

export default function ProjectPicker({
  ws,
  onSelect,
  onCreate,
  onImport,
  onDelete,
  isDeleteLocked,
  error,
  status = "",
  headerActions,
}: {
  ws: Workspace;
  onSelect: (p: Project) => void;
  onCreate: (
    name: string,
    templateId: string,
    sourceProjectId?: string,
  ) => void;
  onImport: () => void;
  onDelete: (project: Project) => void;
  isDeleteLocked: (project: Project) => boolean;
  error: string;
  status?: string;
  headerActions?: ReactNode;
}) {
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const sources = projectTemplateOptions(ws);
  const [source, setSource] = useState(sources[0].id);
  const packetSources = projectPacketSources(ws);
  const [sourceProjectId, setSourceProjectId] = useState("");
  const selectedSource = packetSources.find(
    ({ project }) => project.id === sourceProjectId,
  );
  useEffect(() => {
    if (!selectedSource) setSourceProjectId(packetSources[0]?.project.id ?? "");
  }, [ws, sourceProjectId]);
  useEffect(() => {
    const available = projectTemplateOptions(ws);
    if (!available.some((t) => t.id === source)) setSource(available[0].id);
  }, [ws, source]);
  const projects = (ws.projects ?? []).filter((p) =>
    p.name.toLowerCase().includes(query.toLowerCase()),
  );
  return (
    <main className="project-picker">
      <header className="picker-brand">
        <span className="brand-mark">
          <Zap size={22} fill="currentColor" />
        </span>
        <strong>
          SendP<small>{tr("协议构造与信号联调")}</small>
        </strong>
        <span>{tr("本地工作空间")}</span>
        <div className="app-header-actions">
          {headerActions}
          <ThemeControl />
        </div>
      </header>
      <section className="picker-intro">
        <div>
          <h1>{tr("选择你的联调项目")}</h1>
          <p>
            {tr(
              "将通信地址、动态报文和发送用例放在一起。先完成项目配置，再进入发送控制台。",
            )}
          </p>
        </div>
        <div className="row">
          <Button variant="outline" onClick={onImport}>
            <FolderOpen size={15} />
            {tr("导入工作区")}
          </Button>
          <Button onClick={() => setCreating(true)}>
            <Plus size={16} />
            {tr("创建项目")}
          </Button>
        </div>
      </section>
      {error && (
        <div className="console-error" role="alert">
          {error}
        </div>
      )}
      {status && (
        <p role="status" className="mb-4 text-sm text-muted-foreground">
          {status}
        </p>
      )}
      {creating && (
        <form
          className="panel project-create-form"
          onSubmit={(e) => {
            e.preventDefault();
            onCreate(
              name,
              source,
              source === PROJECT_PACKET_TEMPLATE_ID
                ? sourceProjectId
                : undefined,
            );
          }}
        >
          <div>
            <h2>{tr("创建一个项目")}</h2>
            <p>
              {tr(
                "选择报文配置方式，或从已有项目复刻动态报文，创建后独立配置。",
              )}
            </p>
          </div>
          <label>
            {tr("项目名称")}
            <Input
              autoFocus
              required
              maxLength={120}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={tr("例如：PMA8T 车辆联调")}
            />
          </label>
          <label>
            {tr("模板模式")}
            <Select value={source} onValueChange={setSource}>
              <SelectTrigger className="w-full" aria-label={tr("模板模式")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {sources.map((t) => (
                  <SelectItem value={t.id} key={t.id}>
                    {tr(t.name)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <small className="help-text">
              {tr(sources.find((t) => t.id === source)?.description ?? "")}
            </small>
          </label>
          {source === PROJECT_PACKET_TEMPLATE_ID && (
            <label>
              {tr("来源项目")}
              {packetSources.length ? (
                <>
                  <Select
                    value={sourceProjectId}
                    onValueChange={setSourceProjectId}
                  >
                    <SelectTrigger
                      className="w-full"
                      aria-label={tr("复刻来源项目")}
                    >
                      <SelectValue placeholder={tr("选择来源项目")} />
                    </SelectTrigger>
                    <SelectContent>
                      {packetSources.map(({ project }) => (
                        <SelectItem value={project.id} key={project.id}>
                          {project.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {selectedSource && (
                    <small className="help-text">
                      {selectedSource.template.fields.length}{" "}
                      {tr("个顶层字段 ·")}{" "}
                      {Object.keys(selectedSource.template.variables).length}{" "}
                      {tr("个变量")}
                      {selectedSource.template.signalTable
                        ? ` · ${selectedSource.template.signalTable.name}`
                        : ""}
                    </small>
                  )}
                </>
              ) : (
                <small className="help-text" role="status">
                  {tr(
                    "还没有配置动态报文的项目，请先在已有项目中配置报文字段。",
                  )}
                </small>
              )}
            </label>
          )}
          <div className="row">
            <Button
              type="button"
              variant="outline"
              onClick={() => setCreating(false)}
            >
              {tr("取消")}
            </Button>
            <Button
              type="submit"
              disabled={
                source === PROJECT_PACKET_TEMPLATE_ID && !selectedSource
              }
            >
              {tr("创建并开始配置")}
              <ArrowRight size={14} />
            </Button>
          </div>
        </form>
      )}
      <div className="picker-list-heading">
        <h2 tabIndex={-1}>
          {tr("我的项目")} <span>{ws.projects?.length ?? 0}</span>
        </h2>
        <label className="picker-search">
          <Search size={16} aria-hidden="true" />
          <Input
            type="search"
            className="pl-9!"
            aria-label={tr("搜索项目")}
            placeholder={tr("搜索项目")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
      </div>
      <div className="project-card-grid">
        {projects.map((p, index) => (
          <article className="project-card-wrap" key={p.id}>
            <button
              className="project-card"
              style={{ "--card-order": Math.min(index, 5) } as CSSProperties}
              onClick={() => onSelect(p)}
            >
              <div className="project-card-top">
                <span className="project-card-icon">
                  <FolderOpen size={23} />
                </span>
              </div>
              <h3>{p.name || tr("未命名项目")}</h3>
              <p>
                {p.description ||
                  tr("配置通信地址与报文结构，建立可复用的信号发送用例。")}
              </p>
              <div className="project-card-stats">
                <span>
                  <Network size={14} />
                  {p.connectionIds.length} {tr("个地址")}
                </span>
                <span>
                  <Braces size={14} />
                  {p.cases.length} {tr("个用例")}
                </span>
              </div>
              <footer>
                <span>{p.configured ? tr("打开项目") : tr("继续配置")}</span>
                <ArrowRight size={17} />
              </footer>
            </button>
            <div className="project-card-actions">
              <Badge variant={p.configured ? "default" : "secondary"}>
                {p.configured ? tr("可进入控制台") : tr("待完成配置")}
              </Badge>
              <ProjectDeleteButton
                project={p}
                onDelete={onDelete}
                disabled={isDeleteLocked(p)}
                compact
              />
            </div>
          </article>
        ))}
      </div>
      {!projects.length && (
        <section className="picker-empty panel">
          <Settings2 size={32} />
          <h2>{query ? tr("没有找到匹配项目") : tr("还没有联调项目")}</h2>
          <p>
            {query
              ? tr("调整搜索词，或者创建一个新项目。")
              : tr(
                  "创建项目后，依次配置通信地址与动态报文，即可开始发送信号。",
                )}
          </p>
          <Button onClick={() => setCreating(true)}>
            <Plus size={15} />
            {tr("创建项目")}
          </Button>
        </section>
      )}
      <footer className="picker-footer">
        <span>
          <i className="status-dot live" />
          {tr("配置保存在本机")}
        </span>
        <span>Rust + Tauri 2 · TCP / UDP / WebSocket</span>
      </footer>
    </main>
  );
}
