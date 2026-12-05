import { describe, expect, it } from "vitest";
import {
  copyField,
  fieldLevels,
  fieldSpans,
  paintBytes,
  replaceFields,
} from "./packetEditor";
import { field } from "./types";
import type { Span } from "./types";

describe("nested packet editor", () => {
  it("edits and copies fields within the chosen group when child IDs are reused", () => {
    const child = { ...field("载荷", "hex", "01"), id: "data" };
    const checksum = { ...field("校验", "sum8"), range: [child.id] };
    const group = { ...field("组", "group"), children: [child, checksum] };
    const duplicate = copyField(group);
    const fields = replaceFields(
      [group, duplicate],
      [duplicate.id],
      (siblings) =>
        siblings.map((entry) =>
          entry.id === child.id ? { ...entry, value: "02" } : entry,
        ),
    );
    expect(duplicate.id).not.toBe(group.id);
    expect(fieldLevels(fields, [group.id]).at(-1)?.fields[0].value).toBe("01");
    expect(fieldLevels(fields, [duplicate.id]).at(-1)?.fields[0].value).toBe(
      "02",
    );
    expect(fields[1].children[1].range).toEqual(["data"]);
    expect(fieldLevels(fields, ["removed"]).at(-1)?.fields).toEqual(fields);
  });

  it("locates bytes in each repeat, clipping children at the group boundary and leaving suffix bytes unowned", () => {
    const spans: Span[] = [
      { id: "header", name: "包头", offset: 0, length: 1 },
      {
        id: "group",
        name: "组",
        offset: 1,
        length: 4,
        unitLength: 2,
        children: [
          { id: "a", name: "字段 A", offset: 0, length: 1 },
          { id: "b", name: "字段 B", offset: 1, length: 3 },
          { id: "c", name: "字段 C", offset: 4, length: 1 },
        ],
      },
    ];
    expect(
      paintBytes(spans, 6).map((path) => path.map((span) => span.id)),
    ).toEqual([
      ["header"],
      ["group", "a"],
      ["group", "b"],
      ["group", "a"],
      ["group", "b"],
      [],
    ]);
    expect(
      fieldSpans(spans, ["group"]).map(({ offset, length }) => [
        offset,
        length,
      ]),
    ).toEqual([
      [1, 1],
      [2, 1],
      [5, 0],
    ]);
  });
});
