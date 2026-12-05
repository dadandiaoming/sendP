import { describe, expect, it } from "vitest";
import { formatJsonMessage, validateJsonMessage } from "./jsonMessages";
import { initialWorkspace, validateWorkspace } from "./types";
import {
  createProjectWorkspace,
  connectionIssue,
  projectReadiness,
  BLANK_TEMPLATE_ID,
} from "./projectWorkflow";
import { buildCasePayload, newCase } from "./projectModel";

describe("WebSocket JSON messages", () => {
  it("validates JSON and UTF-8 size and formats without losing large integers or escapes", () => {
    const text =
      '{"id":18446744073709551615,"text":"中文","items":[0,true,null,{},[]],"escaped":"a\\\"b\\n"}';
    const formatted = formatJsonMessage(text);
    expect(formatted).toContain("18446744073709551615");
    expect(JSON.parse(formatted)).toEqual(JSON.parse(text));
    expect(formatJsonMessage('{"x":1e999}')).toContain("1e999");
    for (const value of ["0", "null", "[]", "{}", '"中文"', "true"])
      expect(() => validateJsonMessage(value)).not.toThrow();
    for (const value of [
      "",
      "{bad}",
      '{"a":1,}',
      "undefined",
      "中".repeat(350000),
    ])
      expect(() => validateJsonMessage(value)).toThrow();
  });
  it("permits ws/wss endpoints and empty report templates for JSON-only projects", () => {
    const ws = initialWorkspace();
    const next = createProjectWorkspace(ws, "WebSocket", BLANK_TEMPLATE_ID);
    next.project.connectionIds = [ws.connections[0].id];
    const connection = next.workspace.connections[0];
    connection.protocol = "websocket";
    for (const endpoint of [
      "ws://127.0.0.1:8080/events",
      "wss://example.com/events?key=demo",
      "ws://[::1]:9000/",
    ]) {
      connection.websocketUrl = endpoint;
      expect(connectionIssue(connection)).toBe("");
    }
    expect(projectReadiness(next.workspace, next.project).issues).toEqual([]);
    for (const endpoint of [
      "",
      "http://example.com",
      "ws://example.com/#x",
      "ws://user:pass@example.com",
    ]) {
      connection.websocketUrl = endpoint;
      expect(connectionIssue(connection)).not.toBe("");
    }
    connection.websocketUrl = "ws://127.0.0.1:8080";
    connection.transmitFormat = "base64-line";
    expect(connectionIssue(connection)).toContain("Base64");
    connection.transmitFormat = "raw";
    const item = newCase(next.project);
    item.jsonText = '{"value":1}';
    next.project.cases.push(item);
    const payload = buildCasePayload(
      next.workspace.templates.find((t) => t.id === next.project.templateId)!,
      item,
      [],
    );
    expect(payload.mode).toBe("json");
    expect(payload.value).toBe(item.jsonText);
    expect(payload.packet.fields).toEqual([]);
    expect(() =>
      validateWorkspace(JSON.parse(JSON.stringify(next.workspace))),
    ).not.toThrow();
    item.jsonText = "{bad}";
    expect(() => buildCasePayload(ws.templates[0], item, [])).toThrow("JSON");
    expect(() => validateWorkspace(next.workspace)).toThrow("JSON");
  });
});
