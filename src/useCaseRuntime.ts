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
    let unlistenAlarm: (() => void) | undefined;
    if (isTauri()) {
      void listen("schedule-alarm", () => {
        if (!disposed) runner.tick();
      })
        .then((fn) => {
          if (disposed) fn();
          else unlistenAlarm = fn;
        })
        .catch(() => {
          /* The foreground clock also checks due tasks. */
        });
    }
    if (isTauri())
      listen<NetworkEvent>("network-event", ({ payload }) => {
        if (!disposed) {
          const run = runner.receive(payload);
          if (payload.kind === "tx" && run) onTxRef.current?.(payload, run);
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
    const timer = window.setInterval(() => {
      const at = Date.now();
      runner.tick(at);
      setNow(at);
    }, 500);
    return () => {
      disposed = true;
      mounted.current = false;
      unlisten?.();
      unlistenAlarm?.();
      if (isTauri())
        void invoke("set_schedule_alarm", { at: null }).catch(() => {});
      window.clearInterval(timer);
      runner.dispose();
    };
  }, []);
  const runner = engine.current;
  const schedules = runner.schedules;
  const next = Math.min(
    ...Object.values(schedules).map((plan) => plan.startAt),
  );
  useEffect(() => {
    if (ready && isTauri())
      void invoke("set_schedule_alarm", {
        at: Number.isFinite(next) ? next : null,
      }).catch(() => {});
  }, [ready, next]);
  return {
    runs: runner.runs,
    getRun: (key: string) => runner.runs[key],
    schedules,
    scheduleEvents: runner.scheduleEvents,
    arm: runner.arm.bind(runner),
    stopTrain: runner.stopTrain.bind(runner),
    ready,
    now,
    start: runner.start.bind(runner),
    stop: runner.stop.bind(runner),
  };
}
