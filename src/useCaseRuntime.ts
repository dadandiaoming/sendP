import { useEffect, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { CaseRun } from "./caseRunner";
import type { NetworkEvent } from "./types";
import { MultiCaseRunner } from "./multiCaseRunner";
export { caseStatusNames, isCaseActive } from "./caseRunner";
export type { CaseRun, CaseStatus } from "./caseRunner";

export function useCaseRuntime(
  onTx?: (event: NetworkEvent, run: CaseRun) => void,
) {
  const onTxRef = useRef(onTx);
  onTxRef.current = onTx;
  const [, refresh] = useState(0);
  const mounted = useRef(false);
  const engine = useRef<MultiCaseRunner | null>(null);
  if (!engine.current)
    engine.current = new MultiCaseRunner(invoke, () => {
      if (mounted.current) refresh((n) => n + 1);
    });
  const [ready, setReady] = useState(false);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const runner = engine.current!;
    mounted.current = true;
    runner.active = true;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    if (isTauri())
      listen<NetworkEvent>("network-event", ({ payload }) => {
        if (!disposed) {
          runner.receive(payload);
          if (payload.kind === "tx") {
            const run = Object.values(runner.engine.runs).find(
              (r) => r.id === payload.connectionId,
            );
            if (run) onTxRef.current?.(payload, run);
          }
        }
      })
        .then((fn) => {
          if (disposed) fn();
          else {
            unlisten = fn;
            runner.ready = true;
            setReady(true);
          }
        })
        .catch(() => setReady(false));
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => {
      disposed = true;
      mounted.current = false;
      unlisten?.();
      window.clearInterval(timer);
      runner.dispose();
    };
  }, []);
  const runner = engine.current;
  return {
    runs: runner.runs,
    ready,
    now,
    start: runner.start.bind(runner),
    stop: runner.stop.bind(runner),
  };
}
