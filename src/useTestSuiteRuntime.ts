import { useEffect, useRef, useState } from "react";
import type { useCaseRuntime } from "./useCaseRuntime";
import { TestSuiteRunner } from "./testSuite";

export function useTestSuiteRuntime(
  caseRuntime: ReturnType<typeof useCaseRuntime>,
) {
  const runtimeRef = useRef(caseRuntime);
  runtimeRef.current = caseRuntime;
  const [, refresh] = useState(0);
  const mounted = useRef(false);
  const runnerRef = useRef<TestSuiteRunner | null>(null);

  if (!runnerRef.current) {
    runnerRef.current = new TestSuiteRunner(
      {
        isReady: () => runtimeRef.current.ready,
        getRun: (key) => runtimeRef.current.getRun(key),
        hasSchedule: (key) => Boolean(runtimeRef.current.schedules[key]),
        startCase: (projectId, item, template, targets, definitions) =>
          runtimeRef.current.start(
            projectId,
            item,
            template,
            targets,
            definitions,
          ),
        stopCase: (key) => runtimeRef.current.stop(key),
      },
      () => {
        if (mounted.current) refresh((n) => n + 1);
      },
    );
  }

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      runnerRef.current?.dispose();
    };
  }, []);

  const runner = runnerRef.current;
  return {
    runs: runner.runs,
    start: runner.start.bind(runner),
    stop: runner.stop.bind(runner),
    stopProjectSuites: runner.stopProjectSuites.bind(runner),
  };
}
