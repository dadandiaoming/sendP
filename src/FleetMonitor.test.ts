import { expect, it } from "vitest";
import { fleetMetrics } from "./FleetMonitor";
import type { CaseRun } from "./caseRunner";

it("distinguishes staggered starts and delayed trains and ignores old traffic", () => {
  const target = {
    status: "running",
    startedAt: 1000,
    notBefore: 11000,
    item: { intervalMs: 500 },
    errors: 0,
    traffic: [
      { second: 1, tx: 900, rx: 0 },
      { second: 12, tx: 500, rx: 0 },
    ],
  } as CaseRun;
  expect(fleetMetrics(target, 10000)).toMatchObject({
    waiting: true,
    abnormal: false,
  });
  expect(fleetMetrics(target, 12500).delayed).toBe(false);
  expect(fleetMetrics(target, 13000)).toMatchObject({
    delayed: true,
    rate: 50,
  });
  target.lastTxAt = 12950;
  expect(fleetMetrics(target, 13000)).toMatchObject({
    age: 50,
    abnormal: false,
  });
  target.status = "completed";
  expect(fleetMetrics(target, 20000).delayed).toBe(false);
});
