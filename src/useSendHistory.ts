import { useEffect, useRef, useState } from "react";
import type { NetworkEvent } from "./types";
import { appendHistory, HISTORY_KEY, readHistory } from "./sendHistory";
import type { HistoryMeta, SendHistoryEntry, LiveWrites } from "./sendHistory";
export function useSendHistory() {
  const [initial] = useState(() => {
    try {
      return {
        entries: readHistory(
          typeof localStorage === "undefined"
            ? null
            : localStorage.getItem(HISTORY_KEY),
        ),
        warning: "",
      };
    } catch {
      return {
        entries: [] as SendHistoryEntry[],
        warning: "本地发送历史无法读取；可清空后重新记录。",
      };
    }
  });
  const [entries, setEntries] = useState(initial.entries);
  const [warning, setWarning] = useState(initial.warning);
  const current = useRef(entries);
  const live = useRef(new Map<string, LiveWrites>());
  const pending = useRef(
    new Map<
      string,
      { meta: HistoryMeta; event: NetworkEvent; count: number }
    >(),
  );
  const blocked = useRef(!!initial.warning);
  function persist(next: SendHistoryEntry[]) {
    if (blocked.current) return;
    try {
      localStorage.setItem(HISTORY_KEY, JSON.stringify(next));
      setWarning("");
    } catch {
      setWarning(
        "历史暂存内存，本地存储空间不足。请导出需要的记录并清理历史。",
      );
    }
  }
  function flush() {
    if (!pending.current.size) return;
    let next = current.current;
    for (const item of pending.current.values()) {
      const { projectId } = item.meta;
      let counts = live.current.get(projectId);
      if (!counts) {
        counts = new WeakMap();
        live.current.set(projectId, counts);
      }
      next = appendHistory(next, item.meta, item.event, item.count, counts);
    }
    pending.current.clear();
    current.current = next;
    setEntries(next);
    persist(next);
  }
  useEffect(() => {
    const timer = window.setInterval(flush, 250);
    window.addEventListener("pagehide", flush);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, []);
  return {
    entries,
    warning,
    record(meta: HistoryMeta, event: NetworkEvent) {
      if (event.kind !== "tx" || !event.bytes.length) return;
      const previous = pending.current.get(meta.id);
      if (previous && previous.event.timestamp > event.timestamp) return;
      pending.current.set(meta.id, {
        meta,
        event,
        count: (previous?.count ?? 0) + 1,
      });
    },
    clear(projectId: string) {
      flush();
      live.current.delete(projectId);
      const next = current.current.filter((e) => e.projectId !== projectId);
      current.current = next;
      setEntries(next);
      blocked.current = false;
      persist(next);
    },
  };
}
