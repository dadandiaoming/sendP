import { describe, expect, it, vi, afterEach } from "vitest";
import {
  createPma8tTemplate,
  field,
  initialWorkspace,
  newConnection,
  validateWorkspace,
} from "./types";
import type { NetworkEvent } from "./types";
import {
  buildCasePayload,
  newCase,
  newProject,
  caseKey,
  caseSignals,
} from "./projectModel";
import {
  trainList,
  trainCase,
  validateFleetTargets,
  scheduleWindow,
  stageAt,
  validateSimulation,
  localStamp,
  scenarioDuration,
  remapScenario,
  previewFrames,
} from "./simulation";
import type { FaultScenario } from "./simulation";
import { MultiCaseRunner } from "./multiCaseRunner";
import { targetKey, targetName } from "./caseRunner";
import type { CaseInvoke } from "./caseRunner";
import { reorderStages } from "./FaultScenarioEditor";

const timeline = (): FaultScenario => ({
  stages: ["正常", "故障", "恢复"].map((name, i) => ({
    name,
    durationMs: 1000,
    transition: i === 2 ? "linear" : "step",
  })),
  tracks: { "field:door": ["0", "1", "0"], "field:speed": ["90", "12", "90"] },
  repeat: false,
});
const setup = () => {
  const ws = initialWorkspace();
  const template = ws.templates[0];
  template.fields = [
    { ...field("车号", "string", "${trainNumber}"), id: "train", size: 4 },
    { ...field("门", "u8", "0"), id: "door" },
    { ...field("速度", "i16", "90"), id: "speed" },
  ];
  template.variables = { trainNumber: "0042" };
  const project = newProject(ws);
  project.templateId = template.id;
  const item = newCase(project);
  item.signals = { "field:door": "0", "field:speed": "90" };
  item.variables = { trainNumber: "0099", carriage: "3" };
  const key = caseKey(project.id, item.id);
  project.cases = [item];
  ws.projects = [project];
  const definitions = caseSignals(template, []);
  const build = () => buildCasePayload(template, item, definitions);
  const invoke = vi.fn(
    async (command: string, _args?: Record<string, unknown>) =>
      command === "build_packet"
        ? { bytes: [1], hex: "01", spans: [] }
        : undefined,
  );
  const runner = new MultiCaseRunner(invoke as CaseInvoke);
  runner.ready = true;
  const arm = () =>
    runner.arm(project.id, item, template, ws.connections, definitions);
  const run = () =>
    runner.start(project.id, item, template, ws.connections, definitions);
  function event(
    index: number,
    kind: string,
    update: Partial<NetworkEvent> = {},
  ) {
    runner.receive({
      connectionId: runner.runs[key].targets![index].id,
      kind,
      bytes: [],
      timestamp: Date.now(),
      peer: "",
      message: kind,
      tx: 0,
      rx: 0,
      txBytes: 0,
      rxBytes: 0,
      ...update,
    });
  }
  const calls = (name: string) =>
    invoke.mock.calls.filter(([cmd]) => cmd === name).map(([, args]) => args!);
  const schedule = (repeat: "daily" | "once" = "once") => {
    vi.useFakeTimers();
    const startAt = +new Date(2027, 0, 31, 23, 50);
    const stopAt = startAt + 1800000;
    vi.setSystemTime(startAt - 10000);
    item.schedule = {
      repeat,
      start: localStamp(startAt),
      end: localStamp(stopAt),
    };
    return { startAt, stopAt };
  };
  return {
    ws,
    template,
    project,
    item,
    key,
    definitions,
    build,
    runner,
    arm,
    run,
    event,
    calls,
    schedule,
  };
};
afterEach(() => vi.useRealTimers());
describe("multi-train case", () => {
  it("accepts mixed ranges, normalizes four digits and rejects duplicates and oversized ranges", () => {
    const numbers = (numbers: string, staggerMs = 0) =>
      trainList({ numbers, staggerMs });
    expect(numbers("3-5，0008、10 至 11")).toEqual([
      "0003",
      "0004",
      "0005",
      "0008",
      "0010",
      "0011",
    ]);
    expect(numbers("1-100")).toHaveLength(100);
    for (const bad of [
      "",
      "1",
      "12-8",
      "0001,1",
      "0001-0101",
      "0.5-7",
      "12345",
      "1-2,2-3",
      "1-2,XYZ",
    ])
      expect(() => numbers(bad)).toThrow();
    expect(() => numbers("1-2", 60001)).toThrow();
  });
  it("isolates train variables, preserves template, fans out over addresses and stops only the selected train", async () => {
    const s = setup();
    const udp = { ...newConnection(), protocol: "udp" };
    s.ws.connections.push(udp);
    s.item.connectionIds = [s.item.connectionId, udp.id];
    s.item.fleet = { numbers: "7-8", staggerMs: 320 };
    const original = structuredClone(s.item);
    await s.run();
    expect(s.item).toEqual(original);
    expect(s.template.variables.trainNumber).toBe("0042");
    const targets = s.runner.runs[s.key].targets!;
    expect(targets.map((t) => t.payload!.packet.variables.trainNumber)).toEqual(
      ["0007", "0007", "0008", "0008"],
    );
    expect(
      targets.every((t) => t.payload!.packet.variables.carriage === "3"),
    ).toBe(true);
    expect(new Set(targets.map(targetKey)).size).toBe(4);
    expect(targetName(targets[2])).toContain("0008");
    const opens = s.calls("open_connection");
    expect(Number(opens[3].notBefore) - Number(opens[0].notBefore)).toBe(320);
    await s.runner.stopTrain(s.key, "0007");
    s.event(0, "connected");
    s.event(2, "connected");
    s.event(2, "job-start");
    expect(s.calls("start_job")).toHaveLength(1);
    expect(s.runner.runs[s.key].status).toBe("running");
    expect(targets.slice(0, 2).every((t) => t.status === "stopped")).toBe(true);
    await s.runner.stop(s.key);
    expect(s.runner.runs[s.key].status).toBe("stopped");
  });
  it("keeps counters and signal history independent across 30 trains", async () => {
    const s = setup();
    s.item.fleet = { numbers: "1-30", staggerMs: 0 };
    await s.run();
    for (let i = 0; i < 30; i++) {
      s.event(i, "connected");
      s.event(i, "tx", { tx: 1, bytes: [i], spans: [], elapsedMs: i * 50 });
    }
    const run = s.runner.runs[s.key];
    expect(run.tx).toBe(30);
    expect(run.targets?.map((t) => t.lastElapsedMs)).toEqual(
      Array.from({ length: 30 }, (_, i) => i * 50),
    );
    expect(run.targets?.[18].lastBytes).toEqual([18]);
    expect(run.targets?.[19].signalHistory.frames[0].bytes[0]).toBe(19);
    await s.runner.stop(s.key);
    s.item.fleet = undefined;
    await s.run();
    expect(Object.keys(s.runner.engine.runs)).toHaveLength(1);
    expect(s.runner.runs[s.key].payload!.packet.variables.trainNumber).toBe(
      "0099",
    );
  });
  it("refuses an unbound train variable, an incompatible transport and a fixed source port", async () => {
    const s = setup();
    s.item.fleet = { numbers: "1-2", staggerMs: 0 };
    s.item.signals["field:train"] = "0000";
    await expect(s.run()).rejects.toThrow("trainNumber");
    delete s.item.signals["field:train"];
    s.ws.connections[0].protocol = "tcp-server";
    await expect(s.run()).rejects.toThrow("TCP");
    s.ws.connections[0].protocol = "udp";
    s.ws.connections[0].localPort = 9999;
    await expect(s.run()).rejects.toThrow("绑定端口");
    expect(() =>
      validateFleetTargets({ numbers: "1-51", staggerMs: 0 }, [
        newConnection(),
        newConnection(),
      ]),
    ).toThrow("100");
    expect(s.calls("open_connection")).toHaveLength(0);
  });
  it("binds a fixed text field for a batch without modifying the original template", async () => {
    const s = setup();
    s.template.fields[0].value = "0412";
    s.item.fleet = { numbers: "1-2", staggerMs: 0, fieldId: "train" };
    await s.run();
    const targets = s.runner.runs[s.key].targets!;
    expect(targets[0].payload!.packet.fields[0].value).toBe("${trainNumber}");
    expect(targets[1].payload!.packet.variables.trainNumber).toBe("0002");
    expect(s.template.fields[0].value).toBe("0412");
    s.template.fields[0].size = 3;
    expect(s.build).toThrow("车号字段");
  });
});

describe("calendar scheduling", () => {
  it("rolls daily times on the local calendar and supports overnight stop", () => {
    const s = setup(),
      { startAt, stopAt } = s.schedule("daily");
    expect(scheduleWindow(s.item.schedule!, startAt - 1)).toEqual({
      startAt,
      stopAt,
    });
    const next = scheduleWindow(s.item.schedule!, startAt);
    expect(localStamp(next.startAt)).toBe("2027-02-01T23:50:00");
    expect(localStamp(next.stopAt!)).toBe("2027-02-02T00:20:00");
    expect(
      localStamp(
        scheduleWindow(s.item.schedule!, +new Date(2028, 1, 29, 10, 10))
          .startAt,
      ),
    ).toBe("2028-02-29T23:50:00");
  });
  it("checks invalid calendar dates and overlap, allows expired settings to load without arming", () => {
    const s = setup(),
      { startAt } = s.schedule("daily");
    const plan = s.item.schedule!;
    for (const start of [
      "",
      "2027-02-30T10:00",
      "2027-03-31T24:00",
      "2027-03-04",
      "2027-01-31T23:00Z",
    ])
      expect(() => scheduleWindow({ ...plan, start }, Date.now())).toThrow();
    expect(() =>
      scheduleWindow({ ...plan, end: plan.start }, Date.now()),
    ).toThrow();
    expect(() =>
      scheduleWindow({ ...plan, end: "2027-02-01T23:50" }, Date.now()),
    ).toThrow("次日");
    vi.setSystemTime(startAt + 1000);
    s.item.schedule = { ...plan, repeat: "once" };
    expect(() => validateWorkspace(s.ws)).not.toThrow();
    expect(s.arm).toThrow("已过");
  });
  it("refuses stopping before the last train starts and allows scheduled JSON for a single client", () => {
    const s = setup(),
      { startAt } = s.schedule();
    s.item.fleet = { numbers: "1-3", staggerMs: 2000 };
    s.item.schedule!.end = localStamp(startAt + 4000);
    expect(s.arm).toThrow("错峰");
    s.item.fleet = undefined;
    s.item.jsonText = '{"ok":true}';
    s.ws.connections[0].protocol = "websocket";
    s.arm();
    expect(s.runner.schedules[s.key].startAt).toBe(startAt);
    s.runner.dispose();
    s.runner.tick(startAt);
    expect(s.runner.schedules).toEqual({});
    expect(s.calls("open_connection")).toHaveLength(0);
  });
  it("never connects on save or arm, starts a snapshot exactly once and passes its cutoff to the native session", async () => {
    const s = setup(),
      { startAt, stopAt } = s.schedule();
    s.arm();
    s.item.variables!.trainNumber = "5555";
    s.ws.connections[0].host = "changed";
    await s.run();
    s.runner.tick(startAt - 1);
    expect(s.calls("open_connection")).toHaveLength(0);
    vi.setSystemTime(startAt);
    s.runner.tick();
    s.runner.tick();
    await vi.advanceTimersByTimeAsync(1);
    expect(s.calls("open_connection")).toHaveLength(1);
    expect(s.calls("open_connection")[0]).toMatchObject({
      stopAt,
      config: { host: "127.0.0.1" },
    });
    expect(s.runner.runs[s.key].payload!.packet.variables.trainNumber).toBe(
      "0099",
    );
    expect(s.runner.schedules[s.key]).toBeUndefined();
    s.event(0, "schedule-end");
    s.event(0, "closed");
    s.event(0, "connected");
    expect(s.runner.runs[s.key].status).toBe("completed");
    expect(s.calls("start_job")).toHaveLength(0);
  });
  it("cancels pending tasks, skips a missed window and prevents concurrent daily runs", async () => {
    const s = setup(),
      { startAt } = s.schedule("daily");
    s.arm();
    await s.runner.stop(s.key);
    s.runner.tick(startAt);
    expect(s.calls("open_connection")).toHaveLength(0);
    s.arm();
    vi.setSystemTime(startAt + 65000);
    s.runner.tick();
    expect(s.runner.scheduleEvents[0].message).toContain("错过");
    expect(s.calls("open_connection")).toHaveLength(0);
    vi.setSystemTime(s.runner.schedules[s.key].startAt);
    s.runner.tick();
    await vi.advanceTimersByTimeAsync(1);
    s.event(0, "connected");
    s.event(0, "job-start");
    vi.setSystemTime(s.runner.schedules[s.key].startAt);
    s.runner.tick();
    expect(s.runner.scheduleEvents[0].message).toContain("跳过");
    expect(s.calls("open_connection")).toHaveLength(1);
    s.event(0, "schedule-end");
    vi.setSystemTime(s.runner.schedules[s.key].startAt);
    s.runner.tick();
    await vi.advanceTimersByTimeAsync(1);
    expect(s.calls("open_connection")).toHaveLength(2);
    await s.runner.stop(s.key);
    expect(s.runner.schedules[s.key]).toBeUndefined();
    expect(s.runner.runs[s.key].status).toBe("stopped");
  });
});

describe("fault scenario", () => {
  it(
    "maps a real PMA8T full-data signal to each train without changing the template",
    { timeout: 30000 },
    async () => {
      const s = setup();
      const preset = createPma8tTemplate();
      const { default: catalog } = await import("./pma8t/signals.json");
      const definitions = caseSignals(preset, catalog);
      const door = definitions.find(
        (signal) => signal.pma?.id === "500010003700",
      )!;
      expect(door.key).toBe("pma:3");
      s.item.signals = { [door.key]: "0" };
      s.item.scenario = {
        ...timeline(),
        repeat: true,
        tracks: { [door.key]: ["0", "1", "0"] },
      };
      s.item.fleet = { numbers: "1,2,30", staggerMs: 200 };
      s.item.count = 0;
      const original = structuredClone(preset);
      await s.runner.start(
        s.project.id,
        s.item,
        preset,
        s.ws.connections,
        definitions,
      );
      const targets = s.runner.runs[s.key].targets!;
      expect(
        targets.map((t) => t.payload!.packet.variables.trainNumber),
      ).toEqual(["0001", "0002", "0030"]);
      for (const child of targets) {
        expect(child.payload!.packet.generators).toMatchObject([
          {
            fieldId: "payload",
            kind: "bool",
            bit: 0,
            byteOffset: 2,
            id: "500010003700",
            rule: {
              mode: "timeline",
              repeat: true,
              intervalMs: s.item.intervalMs,
              stages: [
                { value: "0", linear: false },
                { value: "1", linear: false },
                { value: "0", linear: false },
              ],
            },
          },
        ]);
      }
      expect(preset).toEqual(original);
      await s.runner.stop(s.key);
    },
  );
  it("previews the final nominal frame of each stage even with uneven durations and a count cap", () => {
    const s = setup();
    s.item.intervalMs = 500;
    expect(previewFrames(s.item).map((f) => f.elapsedMs)).toEqual([
      0, 500, 1000,
    ]);
    s.item.scenario = timeline();
    s.item.scenario.stages[0].durationMs = 1200;
    s.item.count = 6;
    expect(previewFrames(s.item)).toEqual([
      { label: "1. 正常", iteration: 2, elapsedMs: 1000 },
      { label: "2. 故障", iteration: 4, elapsedMs: 2000 },
      { label: "3. 恢复", iteration: 5, elapsedMs: 2500 },
    ]);
    s.item.count = 0;
    expect(previewFrames(s.item).at(-1)?.elapsedMs).toBe(3000);
  });
  it("accounts for the next sample time before accepting a scheduled recovery", () => {
    const s = setup();
    const { startAt } = s.schedule();
    s.item.scenario = timeline();
    s.item.intervalMs = 750;
    s.item.scenario.stages[0].durationMs = 800;
    s.item.schedule!.end = localStamp(startAt + 2000);
    expect(s.arm).toThrow("定时窗口");
    s.item.schedule!.end = localStamp(startAt + 3000);
    expect(s.arm).not.toThrow();
  });
  it("preserves typed rules in a workspace and passes the scenario duration to each native job", async () => {
    const s = setup();
    s.item.fleet = { numbers: "1,2", staggerMs: 10 };
    s.item.scenario = timeline();
    s.schedule("daily");
    const copy = JSON.parse(JSON.stringify(s.ws));
    validateWorkspace(copy);
    expect(copy.projects?.[0].cases[0]).toEqual(s.item);
    const generated = s.build().packet.generators!;
    expect(generated.map((g) => g.rule.mode)).toEqual(["timeline", "timeline"]);
    expect(generated[1].rule).toMatchObject({
      stages: [{ value: "90" }, { value: "12" }, { value: "90", linear: true }],
    });
    await s.run();
    s.event(0, "connected");
    s.event(1, "connected");
    expect(s.calls("start_job").map((a) => a.request)).toMatchObject([
      { durationMs: 3000 },
      { durationMs: 3000 },
    ]);
    await s.runner.stop(s.key);
    s.item.scenario.repeat = true;
    await s.run();
    s.event(0, "connected");
    expect(s.calls("start_job")[2].request).not.toHaveProperty("durationMs");
  });
  it("keeps signal columns synchronized across stage edits and Excel VID migrations", () => {
    const scenario = timeline();
    const edited = reorderStages(scenario, [2, 0, 1]);
    expect(edited.stages[0].transition).toBe("step");
    expect(edited.tracks["field:speed"]).toEqual(["90", "90", "12"]);
    expect(
      remapScenario(edited, new Map([["field:door", "point:door"]]))?.tracks,
    ).toEqual({ "point:door": ["0", "0", "1"] });
    expect(remapScenario(edited, new Map())).toBeUndefined();
    expect(scenarioDuration(scenario)).toBe(3000);
    expect(
      [0, 999, 1000, 2000, 2999, 3000].map((t) => stageAt(scenario, t)),
    ).toEqual([0, 0, 1, 2, 2, -1]);
    expect(stageAt({ ...scenario, repeat: true }, 3000)).toBe(0);
  });
  it("validates later stages before opening sockets and rejects partial schedules or conflicting generators", async () => {
    const s = setup();
    s.item.scenario = timeline();
    s.item.scenario.tracks["field:door"][2] = "256";
    await expect(s.run()).rejects.toThrow("恢复");
    expect(s.calls("open_connection")).toHaveLength(0);
    s.item.scenario = timeline();
    s.item.generators = {
      "field:door": { mode: "random", min: "0", max: "1" },
    };
    expect(s.build).toThrow("常量");
    s.item.generators = {};
    s.item.scenario.stages[0].durationMs = 20;
    expect(s.build).toThrow("发送间隔");
    s.item.scenario = timeline();
    s.item.scenario.tracks["field:door"].pop();
    expect(() => validateWorkspace(s.ws)).toThrow("信号值");
    s.item.scenario = timeline();
    s.item.count = 1;
    expect(() => validateSimulation(s.item)).toThrow("最后一个");
    s.item.scenario = timeline();
    s.item.count = 0;
    s.item.jsonText = "{}";
    expect(() => validateWorkspace(s.ws)).toThrow("报文结构");
  });
});

it("resolves Kafka partitions by train number including partition zero", () => {
  const item = newCase(newProject(initialWorkspace()));
  item.fleet = {
    numbers: "3,1,2",
    staggerMs: 0,
    kafkaPartitions: { "0001": 0, "0003": 4 },
  };
  const partitions = () =>
    trainList(item.fleet!).map((id) => trainCase(item, id).kafkaPartition);
  expect(partitions()).toEqual([4, 0, undefined]);
  item.kafkaPartition = 2;
  expect(partitions()).toEqual([4, 0, 2]);
  for (const value of [-1, 1.5, 2147483648]) {
    expect(() =>
      trainList({ ...item.fleet!, kafkaPartitions: { "0001": value } }),
    ).toThrow(/分区/);
  }
});
