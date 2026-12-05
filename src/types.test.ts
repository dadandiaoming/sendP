import nestedTemplate from "../examples/nested-protocol.json";
import { describe, expect, it } from "vitest";
import {
  field,
  migratePma8tTemplate,
  initialWorkspace,
  validateWorkspace,
  validateTemplate,
} from "./types";
describe("portable workspace validation", () => {
  it("preserves optional transmit format and rejects unknown formats", () => {
    const ws = initialWorkspace();
    expect(ws.connections[0].transmitFormat).toBeUndefined();
    ws.connections[0].transmitFormat = "base64-line";
    const restored = JSON.parse(JSON.stringify(ws));
    expect(() => validateWorkspace(restored)).not.toThrow();
    expect(restored.connections[0].transmitFormat).toBe("base64-line");
    restored.connections[0].transmitFormat = "unknown";
    expect(() => validateWorkspace(restored)).toThrow("连接配置");
  });

  it("accepts the default schema and preserves forward references", () => {
    const w = initialWorkspace();
    expect(() => validateWorkspace(w)).not.toThrow();
    const t = w.templates[0];
    const length = t.fields.find((f) => f.kind === "length")!;
    expect(t.fields.some((f) => f.id === length.range[0])).toBe(true);
  });
  it("rejects corrupt and duplicate field IDs", () => {
    const t = initialWorkspace().templates[0];
    t.fields[1].id = t.fields[0].id;
    expect(() => validateTemplate(t)).toThrow();
    expect(() => validateWorkspace({ version: 2 })).toThrow();
  });
  it("rejects malformed nested fields and variables", () => {
    const t = initialWorkspace().templates[0];
    t.fields[0].children = [{}] as never;
    expect(() => validateTemplate(t)).toThrow();
    const w = initialWorkspace();
    (w.templates[0].variables as unknown as Record<string, unknown>).bad = 42;
    expect(() => validateWorkspace(w)).toThrow();
  });
  it("accepts a datetime field with default or custom settings and rejects invalid imports", () => {
    const workspace = initialWorkspace();
    const datetime = field("报文时间", "datetime8");
    workspace.templates[0].fields.push(datetime);
    expect(() => validateWorkspace(workspace)).not.toThrow();
    datetime.datetime = { offsetMinutes: -210, millisEncoding: "u16le" };
    expect(() => validateWorkspace(workspace)).not.toThrow();
    datetime.datetime.offsetMinutes = 1440;
    expect(() => validateWorkspace(workspace)).toThrow("日期时间");
    const invalid = structuredClone(workspace) as unknown as {
      templates: { fields: { datetime?: unknown }[] }[];
    };
    invalid.templates[0].fields.at(-1)!.datetime = {
      offsetMinutes: 480,
      millisEncoding: "unsupported",
    };
    expect(() => validateWorkspace(invalid)).toThrow("毫秒编码");
  });
});

it("migrates old project and train padding without replacing user values or explicit directions", () => {
  const workspace = initialWorkspace();
  const template = workspace.templates.find(
    (template) => template.profile === "pma8t-v08",
  )!;
  const project = template.fields.find((field) => field.id === "project")!;
  const train = template.fields.find((field) => field.id === "train")!;
  delete project.padSide;
  delete train.padSide;
  train.pad = 0;
  template.variables.trainNumber = "3";
  const migrated = migratePma8tTemplate(template);
  expect(migrated.fields.find((field) => field.id === "project")?.padSide).toBe(
    "start",
  );
  expect(migrated.fields.find((field) => field.id === "train")).toMatchObject({
    pad: 48,
    padSide: "start",
  });
  expect(migrated.variables.trainNumber).toBe("3");
  project.padSide = "end";
  expect(
    migratePma8tTemplate(template).fields.find(
      (field) => field.id === "project",
    )?.padSide,
  ).toBe("end");
  expect(() =>
    validateTemplate({
      ...template,
      fields: [{ ...project, padSide: "middle" }],
    }),
  ).toThrow("补齐方向");
});

it("accepts the bundled nested protocol template", () => {
  expect(() => validateTemplate(nestedTemplate)).not.toThrow();
});

it("updates legacy PMA8T reserved bytes once and preserves the payload and variables", () => {
  const template = initialWorkspace().templates.find(
    (template) => template.profile === "pma8t-v08",
  )!;
  delete template.pmaHeaderRevision;
  template.variables.trainNumber = "0003";
  const payload = template.fields.find((field) => field.id === "payload")!;
  payload.value = "01 02 03";
  for (const field of template.fields) {
    if (["message-id", "frame-index", "frame-count"].includes(field.id))
      field.value = "0";
  }
  const revised = migratePma8tTemplate(template);
  expect(revised.fields.find((field) => field.id === "message-id")?.value).toBe(
    "11",
  );
  expect(
    revised.fields.find((field) => field.id === "frame-index")?.value,
  ).toBe("10");
  expect(
    revised.fields.find((field) => field.id === "frame-count")?.value,
  ).toBe("0");
  expect(revised.variables.trainNumber).toBe("0003");
  expect(revised.fields.find((field) => field.id === "payload")?.value).toBe(
    "01 02 03",
  );
  revised.fields.find((field) => field.id === "message-id")!.value = "12";
  expect(
    migratePma8tTemplate(revised).fields.find(
      (field) => field.id === "message-id",
    )?.value,
  ).toBe("12");
  expect(
    migratePma8tTemplate(initialWorkspace().templates[0]).pmaHeaderRevision,
  ).toBeUndefined();
});
