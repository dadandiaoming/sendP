import { uid } from "./types";
import type { Field, Span } from "./types";

export const MAX_FIELD_DEPTH = 16;

export function fieldLevels(fields: Field[], path: string[]) {
  const levels = [{ id: "", name: "报文", fields }];
  for (const id of path) {
    const group = levels
      .at(-1)!
      .fields.find((field) => field.id === id && field.kind === "group");
    if (!group) break;
    levels.push({ id, name: group.name, fields: group.children });
  }
  return levels;
}

export function replaceFields(
  fields: Field[],
  path: string[],
  edit: (siblings: Field[]) => Field[],
): Field[] {
  const [id, ...rest] = path;
  if (id === undefined) return edit(fields);
  return fields.map((field) =>
    field.id === id && field.kind === "group"
      ? { ...field, children: replaceFields(field.children, rest, edit) }
      : field,
  );
}

export function fieldSpans(spans: Span[], path: string[]) {
  let base = 0;
  let end = Infinity;
  for (const id of path) {
    const group = spans.find((span) => span.id === id);
    if (!group?.unitLength || !group.length) return [];
    base += group.offset;
    end = Math.min(end, base + group.unitLength);
    spans = group.children ?? [];
  }
  return spans.map((span) => {
    const offset = base + span.offset;
    return {
      ...span,
      offset,
      length: Math.max(0, Math.min(span.length, end - offset)),
    };
  });
}

export function paintBytes(spans: Span[], length: number) {
  const paths: Span[][] = Array.from({ length }, () => []);
  function paint(level: Span[], start: number, end: number, parents: Span[]) {
    for (const span of level) {
      const offset = start + span.offset;
      const stop = Math.min(end, offset + span.length);
      if (stop <= offset) continue;
      const path = [...parents, span];
      for (let i = offset; i < stop; i++) paths[i] = path;
      if (!span.unitLength || !span.children?.length) continue;
      for (let unit = offset; unit < stop; unit += span.unitLength) {
        paint(
          span.children,
          unit,
          Math.min(stop, unit + span.unitLength),
          path,
        );
      }
    }
  }
  paint(spans, 0, length, []);
  return paths;
}

export function copyField(field: Field): Field {
  return { ...structuredClone(field), id: uid(), name: `${field.name} 副本` };
}
