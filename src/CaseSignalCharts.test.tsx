import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";
import CaseSignalCharts from "./CaseSignalCharts";
import { CaseRunner } from "./caseRunner";
import type { CaseInvoke } from "./caseRunner";
import { caseKey, caseSignals, newCase, newProject } from "./projectModel";
import { field, initialWorkspace } from "./types";

describe("selected case signal charts", () => {
  it("makes case and address selection findable and shows an honest empty state", () => {
    const html = renderToString(
      <CaseSignalCharts
        cases={[]}
        selectedKey=""
        onSelect={() => {}}
        connections={[]}
        now={Date.now()}
      />,
    );
    expect(html).toContain('aria-label="图表用例"');
    expect(html).toContain('aria-label="图表目标地址"');
    expect(html).toContain("先选择一个发送用例");
    expect(html).not.toContain('class="trace-value-line"');
  });
  it("renders decoded TX values rather than configuration and retains a stopped run's curve", async () => {
    const ws = initialWorkspace(),
      project = newProject(ws),
      item = newCase(project),
      template = ws.templates[0];
    template.fields = [
      { ...field("测试转速", "u16", "5"), id: "speed", endian: "be" },
    ];
    const signals = caseSignals(template, []);
    item.signals = { "field:speed": "1234" };
    const runner = new CaseRunner((async () => ({
      bytes: [0, 0],
      hex: "00 00",
      spans: [],
    })) as CaseInvoke);
    runner.ready = true;
    await runner.start(project.id, item, template, ws.connections[0], signals);
    const key = caseKey(project.id, item.id),
      run = runner.runs[key];
    const now = Date.now();
    run.startedAt = now - 5000;
    for (let i = 0; i < 3; i++)
      runner.receive({
        connectionId: run.id,
        kind: "tx",
        peer: "",
        message: "",
        timestamp: now - 4500 + i * 1900,
        bytes: [0, 40 + i],
        spans: [{ id: "speed", name: "转速", offset: 0, length: 2 }],
        tx: i + 1,
        rx: 0,
        txBytes: (i + 1) * 2,
        rxBytes: 0,
      });
    await runner.stop(key);
    const html = renderToString(
      <CaseSignalCharts
        cases={[{ key, item, run, signals }]}
        selectedKey={key}
        onSelect={() => {}}
        connections={ws.connections}
        now={now + 100000}
      />,
    );
    expect(html).toContain("测试转速 实际值时序图");
    expect(html).toContain("最近实际值 42");
    expect(html).toContain("1234");
    expect(html).toMatch(/class="trace-value-line" d="M[^\"]+L/);
    expect(html).not.toContain("NaN");
    expect(html).toContain("采样明细");
    expect(html).toContain('aria-label="信号图表采样时刻"');
  });
});
