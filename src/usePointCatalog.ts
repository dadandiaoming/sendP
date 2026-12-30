import { useEffect, useState } from "react";
import { templateMode } from "./types";
import type { Template } from "./types";
import type { Pma8tSignal } from "./pma8tSignals";
import { contextualSignals, getPointTable } from "./pointTables";
import type { PointTable } from "./pointTables";
let builtin: Promise<Pma8tSignal[]> | undefined;
export const loadBuiltinSignals = () =>
  (builtin ??= import("./pma8t/signals.json").then((m) => m.default));
export function usePointCatalog(template: Template | undefined) {
  const source =
    template && templateMode(template) === "excel"
      ? template.signalTable
      : undefined;
  const key = source
    ? JSON.stringify([
        source.id,
        source.fieldId,
        source.baseOffset,
        source.endian,
        source.payloadLength,
        source.signalCount,
        Boolean(source.fullTable),
      ])
    : template &&
        templateMode(template) === "excel" &&
        template.profile === "pma8t-v08"
      ? "builtin"
      : "none";
  const [state, setState] = useState<{
    key: string;
    signals: Pma8tSignal[];
    table?: PointTable;
    error: string;
  }>({ key: "", signals: [], error: "" });
  useEffect(() => {
    let stale = false;
    const load = async () => {
      try {
        let table: PointTable | undefined;
        let signals: Pma8tSignal[] = [];
        if (key !== "none") {
          if (key === "builtin") signals = await loadBuiltinSignals();
          else {
            table = await getPointTable(source!.id);
            for (const name of [
              "fieldId",
              "baseOffset",
              "endian",
              "payloadLength",
              "signalCount",
            ] as const)
              if (source![name] !== table.source[name])
                throw new Error("点表引用与保存的数据不一致，请重新导入点表。");
            if (Boolean(source!.fullTable) !== Boolean(table.source.fullTable))
              throw new Error("点表引用与保存的数据不一致，请重新导入点表。");
            signals = contextualSignals(table);
          }
        }
        if (!stale) setState({ key, signals, table, error: "" });
      } catch (e) {
        if (!stale) setState({ key, signals: [], error: String(e) });
      }
    };
    void load();
    return () => {
      stale = true;
    };
  }, [key]);
  return state.key === key
    ? { ...state, loading: false }
    : {
        key,
        signals: [],
        table: undefined,
        error: "",
        loading: key !== "none",
      };
}
