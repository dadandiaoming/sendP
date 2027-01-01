import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";
import App from "./App";
import ProjectPicker from "./ProjectPicker";
import ProjectSettings from "./ProjectSettings";
import ProjectConsole from "./ProjectConsole";
import NifiDecoder from "./NifiPacketInspector";
import JsonMessageLog from "./JsonMessageLog";
import SignalTableDiffPanel from "./SignalTableDiffPanel";
import TestSuitePanel from "./TestSuitePanel";
import { initialWorkspace } from "./types";
import { newCase } from "./projectModel";
import { newTestSuite } from "./testSuite";
import { createProjectWorkspace, BLANK_TEMPLATE_ID } from "./projectWorkflow";

const noop = () => {};
function fixture() {
  const ws = initialWorkspace();
  const result = createProjectWorkspace(ws, "车辆联调", BLANK_TEMPLATE_ID);
  result.project.connectionIds = [ws.connections[0].id];
  result.project.cases = [newCase(result.project)];
  return result;
}
describe("project entry and two-area page rendering", () => {
  it("starts at project selection without silently creating a project", () => {
    const html = renderToString(<App />);
    expect(html).toContain("选择你的联调项目");
    expect(html).toContain("还没有联调项目");
    expect(html).toContain(
      'class="app-shell configuration-shell" data-sidebar="expanded" hidden=""',
    );
  });
  it("renders project entry, address editor and readiness as separate configuration screens", () => {
    const { workspace: ws, project } = fixture();
    const picker = renderToString(
      <ProjectPicker
        ws={ws}
        onSelect={noop}
        onCreate={noop}
        onImport={noop}
        onDelete={noop}
        isDeleteLocked={() => false}
        error=""
      />,
    );
    expect(picker).toContain("车辆联调");
    expect(picker).toContain("待完成配置");
    for (const page of ["project", "connections", "review"] as const) {
      const html = renderToString(
        <ProjectSettings
          ws={ws}
          project={project}
          page={page}
          setWs={noop}
          lockedIds={new Set()}
          onPacket={noop}
          onAddresses={noop}
          onReview={noop}
          onEnter={noop}
          busy={false}
          error=""
          onDelete={noop}
          deleteLocked={false}
        />,
      );
      expect(html).toContain(
        page === "project"
          ? "项目资料"
          : page === "connections"
            ? 'aria-label="通信协议"'
            : "保存配置，进入控制台",
      );
      if (page === "connections") {
        expect(html).toContain('aria-label="发送封装"');
        expect(html).toContain("原始字节");
      }
      expect(html).not.toContain("NaN");
    }
  });
  it("shows only the current project and distinct sending menu contents", () => {
    const { workspace: ws, project } = fixture();
    const other = createProjectWorkspace(ws, "另一个项目", BLANK_TEMPLATE_ID);
    other.project.cases = [
      { ...newCase(other.project), name: "其他项目的私有用例" },
    ];
    for (const view of ["overview", "cases", "values", "events"] as const) {
      const html = renderToString(
        <ProjectConsole
          ws={other.workspace}
          setWs={noop}
          projectId={project.id}
          view={view}
          runtime={{
            runs: {},
            schedules: {},
            scheduleEvents: [],
            arm: noop,
            stopTrain: async () => {},
            ready: false,
            now: Date.now(),
            start: async () => {},
            stop: async () => {},
          }}
          editConnection={noop}
          editTemplate={noop}
          exportWorkspace={noop}
          onViewChange={noop}
        />,
      );
      expect(html).not.toContain("其他项目的私有用例");
      expect(html).not.toContain("所有项目");
      expect(html).not.toContain("NaN");
      if (view === "overview") {
        expect(html).toContain('aria-label="项目数据看板"');
        expect(html).toContain('aria-label="通信地址实时监控"');
        expect(html).toContain("用例状态分布，共 1 个用例");
        expect(html).toContain("尚无发送记录");
        expect(html).toContain("等待实际采样");
        expect(html).toContain("实际信号与曲线");
        expect(html.indexOf("实际信号与曲线")).toBeLessThan(
          html.indexOf("用例运行状态"),
        );
        expect(html).toContain("启动用例");
        expect(html).not.toContain("启动当前用例");
        expect(html).toContain("启停操作作用于此用例的全部发送地址");
        expect(html).toContain('class="console-diagnostics"');
        expect(html).not.toContain('class="console-diagnostics" open');
        expect(html).not.toContain("先选择一个发送用例");
      }
      if (view === "cases") {
        expect(html).toContain("新建用例");
        expect(html).not.toContain("用例状态分布");
      }
      if (view === "values") expect(html).toContain("信号值对照");
      if (view === "events") expect(html).toContain("最近运行事件");
    }
  });
  it("places signal selection inside case settings before the save action", () => {
    const { workspace: ws, project } = fixture();
    const item = project.cases[0];
    const html = renderToString(
      <ProjectConsole
        ws={ws}
        setWs={noop}
        projectId={project.id}
        view="cases"
        initialDetail={{ projectId: project.id, caseId: item.id }}
        runtime={{
          runs: {},
          schedules: {},
          scheduleEvents: [],
          arm: noop,
          stopTrain: async () => {},
          ready: false,
          now: Date.now(),
          start: async () => {},
          stop: async () => {},
        }}
        editConnection={noop}
        editTemplate={noop}
        exportWorkspace={noop}
        onViewChange={noop}
      />,
    );
    const configStart = html.indexOf('class="panel case-config"');
    const summaryStart = html.indexOf(
      'class="panel case-run-summary"',
      configStart,
    );
    expect(configStart).toBeGreaterThanOrEqual(0);
    expect(summaryStart).toBeGreaterThan(configStart);
    const configHtml = html.slice(configStart, summaryStart);
    expect(configHtml).toContain("用例配置");
    expect(configHtml).toContain("选择发送信号");
    expect(configHtml).toContain("case-selected-summary is-empty");
    expect(configHtml).toContain("保存用例");
    expect(configHtml).toContain("用例信号类型");
    expect(configHtml.indexOf("选择发送信号")).toBeLessThan(
      configHtml.indexOf("保存用例"),
    );
    expect(html).not.toContain('class="panel console-values"');
  });
  it("renders NiFi packet decoder with frame serial filter and Java package ID mapping hint", () => {
    const { project } = fixture();
    const html = renderToString(
      <NifiDecoder projectId={project.id} projectName={project.name} />,
    );
    expect(html).toContain('aria-label="查询车号"');
    expect(html).toContain('aria-label="查询帧序列号"');
    expect(html).toContain("全量表包 ID = 帧序列号 + 1");
    expect(html).not.toContain("NaN");
  });
  it("renders the JSON message log as a collapsed accordion by default", () => {
    const html = renderToString(<JsonMessageLog />);
    expect(html).toContain('class="panel json-message-log"');
    expect(html).toContain("<summary");
    expect(html).toContain("JSON 消息收发");
    expect(html).not.toContain('class="panel json-message-log" open');
    expect(html).not.toContain('open=""');
  });
  it("renders Kafka producer address configuration fields and protocol tag", () => {
    const { workspace: ws, project } = fixture();
    ws.connections[0].protocol = "kafka";
    ws.connections[0].kafkaBrokers = "10.0.0.1:9092, 10.0.0.2:9092";
    ws.connections[0].kafkaTopic = "train-signals-a8s";
    ws.connections[0].kafkaProjectId = "A8S";
    const html = renderToString(
      <ProjectSettings
        ws={ws}
        project={project}
        page="connections"
        setWs={noop}
        lockedIds={new Set()}
        onPacket={noop}
        onAddresses={noop}
        onReview={noop}
        onEnter={noop}
        busy={false}
        error=""
        onDelete={noop}
        deleteLocked={false}
      />,
    );
    expect(html).toContain("Kafka 生产者");
    expect(html).toContain("KAFKA");
    expect(html).toContain('aria-label="Kafka 地址"');
    expect(html).toContain('aria-label="Kafka Topic"');
    expect(html).toContain('aria-label="Kafka 项目标识"');
    expect(html).toContain("train-signals-a8s");
    expect(html).toContain("测试连接");
    expect(html).not.toContain('aria-label="发送封装"');
    expect(html).not.toContain("NaN");
  });
  it("renders SignalTableDiff and TestSuitePanel cleanly without NaN", () => {
    const { workspace: ws, project } = fixture();
    const template = ws.templates.find((t) => t.id === project.templateId)!;
    project.suites = [newTestSuite(project)];

    const diffHtml = renderToString(
      <SignalTableDiffPanel
        project={project}
        template={template}
        projectSignals={[]}
        projectTable={undefined}
      />,
    );
    expect(diffHtml).toContain("基准表（旧版 A）");
    expect(diffHtml).toContain("目标表（新版 B）");
    expect(diffHtml).toContain("导出 Excel 对比报告");
    expect(diffHtml).not.toContain("NaN");

    const suiteHtml = renderToString(
      <TestSuitePanel
        ws={ws}
        setWs={noop}
        project={project}
        template={template}
        catalogSignals={[]}
        catalogTable={undefined}
        suiteRuntime={{
          runs: {},
          start: async () => {},
          stop: async () => {},
          stopProjectSuites: async () => {},
        }}
        onOpenCases={noop}
      />,
    );
    expect(suiteHtml).toContain("测试套件列表");
    expect(suiteHtml).toContain("测试套件 1");
    expect(suiteHtml).toContain("编排步骤");
    expect(suiteHtml).toContain("执行进度与测试报告");
    expect(suiteHtml).toContain("导出 Excel 报告");
    expect(suiteHtml).not.toContain("NaN");
  });
});
