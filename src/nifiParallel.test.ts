import { describe, expect, it } from "vitest";
import {
  matchesTrain,
  nifiConcurrency,
  queryTasks,
  runNifiTasks,
} from "./nifiParallel";
import type { ParseTask, WorkerRequest, WorkerResponse } from "./nifiParallel";
import { normalizeTrain } from "./nifiDecoder";
import type { NifiFrame } from "./nifiDecoder";
function workerFixture(failure = false) {
  let active = 0,
    peak = 0,
    stopped = 0,
    created = 0;
  const createWorker = () => {
    created++;
    const fake = {
      onmessage: null as ((event: MessageEvent<WorkerResponse>) => void) | null,
      onerror: null,
      onmessageerror: null,
      postMessage(request: WorkerRequest) {
        if (request.kind === "init") return;
        active++;
        peak = Math.max(peak, active);
        setTimeout(
          () => {
            active--;
            fake.onmessage?.({
              data: {
                id: request.id,
                ...(failure
                  ? { error: "损坏任务" }
                  : { result: (request.task as ParseTask).name }),
              },
            } as unknown as MessageEvent<WorkerResponse>);
          },
          request.id === 0 ? 25 : 1,
        );
      },
      terminate() {
        stopped++;
        fake.onmessage = null;
      },
    };
    return fake as unknown as Worker;
  };
  return { createWorker, stats: () => ({ peak, stopped, created }) };
}
const tasks = Array.from({ length: 6 }, (_, i) => ({
  name: `file-${i}`,
  bytes: new Uint8Array([i]),
}));
describe("NiFi bounded parallel tasks and train filtering", () => {
  it("runs independent tasks concurrently but preserves original file order", async () => {
    const fixture = workerFixture();
    const progress: number[] = [];
    const results = await runNifiTasks<string>(
      "parse",
      tasks,
      {},
      {
        createWorker: fixture.createWorker,
        progress: (done) => progress.push(done),
      },
    );
    expect(results).toEqual(tasks.map((t) => t.name));
    expect(fixture.stats().peak).toBeGreaterThan(1);
    expect(fixture.stats().created).toBeLessThanOrEqual(8);
    expect(fixture.stats().stopped).toBe(fixture.stats().created);
    expect(progress).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });
  it("rejects worker failures and terminates all workers", async () => {
    const fixture = workerFixture(true);
    await expect(
      runNifiTasks("parse", tasks, {}, { createWorker: fixture.createWorker }),
    ).rejects.toThrow("损坏任务");
    expect(fixture.stats().stopped).toBe(fixture.stats().created);
  });
  it("cancels in-flight tasks and cleans up the pool", async () => {
    const fixture = workerFixture(),
      controller = new AbortController();
    const result = runNifiTasks(
      "parse",
      tasks,
      {},
      { createWorker: fixture.createWorker, signal: controller.signal },
    );
    controller.abort();
    await expect(result).rejects.toThrow("取消");
    expect(fixture.stats().stopped).toBe(fixture.stats().created);
  });
  it("requires numeric train input, supports leading zeros, and never matches other trains", () => {
    expect(normalizeTrain("15")).toBe("0015");
    expect(matchesTrain("000015", "0015")).toBe(true);
    expect(matchesTrain("0016", "15")).toBe(false);
    expect(matchesTrain("", "15")).toBe(false);
    expect(() => normalizeTrain("")).toThrow("车号");
    expect(() => normalizeTrain("12345")).toThrow("车号");
    expect(nifiConcurrency(64)).toBe(8);
  });
  it("filters trains before querying, splits large files and preserves packet indices", () => {
    const frame = (train: string) => ({ train }) as NifiFrame;
    const sources = [
      {
        name: "a/raw",
        frames: [
          frame("0016"),
          ...Array.from({ length: 40 }, () => frame("0015")),
        ],
      },
      { name: "b/raw", frames: [frame("0016")] },
    ];
    const jobs = queryTasks(sources, "15", 3);
    expect(jobs).toHaveLength(2);
    expect(jobs[0].frames[0].frameIndex).toBe(1);
    expect(jobs[1].frames.at(-1)?.frameIndex).toBe(40);
    expect(jobs.every((job) => job.sourceIndex === 0)).toBe(true);
    expect(() => queryTasks(sources, "17", 1)).toThrow("没有车号 0017");
  });
  it("filters by frameSerialId including zero and multi-value lists before scheduling query tasks", () => {
    const source = {
      name: "mixed.pcap",
      frames: [0, 1, 2].map(
        (frameSerialId) =>
          ({
            train: "0002",
            frameSerialId,
            packageId: frameSerialId + 1,
          }) as NifiFrame,
      ),
    };
    expect(
      queryTasks([source], "2", 1, 1)[0].frames.map(
        ({ frame }) => frame.frameSerialId,
      ),
    ).toEqual([1]);
    expect(
      queryTasks([source], "2", 1, 0)[0].frames.map(
        ({ frame }) => frame.frameSerialId,
      ),
    ).toEqual([0]);
    expect(
      queryTasks([source], "2", 1, [0, 2])[0].frames.map(
        ({ frame }) => frame.frameSerialId,
      ),
    ).toEqual([0, 2]);
    expect(() => queryTasks([source], "2", 1, 3)).toThrow(
      "帧序列号 3（包 ID 4）",
    );
  });
});
