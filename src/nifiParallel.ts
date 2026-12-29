import type { Pma8tSignal } from "./pma8tSignals";
import type { NifiBatchResult, NifiFrame, NifiSource } from "./nifiDecoder";
import { normalizeTrain } from "./nifiDecoder";
export type ParseTask = {
  name: string;
  bytes: Uint8Array;
  error?: string | null;
};
export type QueryTask = {
  sourceIndex: number;
  name: string;
  frames: { frame: NifiFrame; frameIndex: number }[];
};
export type WorkerInit = {
  signals?: Pma8tSignal[];
  vids?: string[];
  format?: "auto" | "binary" | "hex" | "base64" | "pcap";
};
export type WorkerRequest =
  | { kind: "init"; init: WorkerInit }
  | { kind: "parse" | "query"; id: number; task: ParseTask | QueryTask };
export type WorkerResponse = {
  id: number;
  result?: NifiSource | NifiBatchResult[];
  error?: string;
};
export const nifiConcurrency = (
  cpu = typeof navigator === "undefined" ? 4 : navigator.hardwareConcurrency,
) => Math.max(2, Math.min(8, (cpu || 4) - 1));

// One in-flight task per worker bounds memory; indexed output retains source order
// even when later files finish first. Workers never touch the React/UI thread.
export function runNifiTasks<R>(
  kind: "parse" | "query",
  tasks: (ParseTask | QueryTask)[],
  init: WorkerInit,
  options: {
    signal?: AbortSignal;
    progress?: (done: number, total: number) => void;
    createWorker?: () => Worker;
  } = {},
): Promise<R[]> {
  if (!tasks.length) return Promise.resolve([]);
  return new Promise((resolve, reject) => {
    const workers: Worker[] = [];
    const output = new Array<R>(tasks.length);
    let next = 0,
      done = 0,
      settled = false;
    const cleanup = () => {
      workers.forEach((worker) => worker.terminate());
      options.signal?.removeEventListener("abort", abort);
    };
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    const abort = () => fail(new Error("并行解析任务已取消"));
    if (options.signal?.aborted) {
      abort();
      return;
    }
    options.signal?.addEventListener("abort", abort, { once: true });
    const dispatch = (worker: Worker) => {
      if (settled || next >= tasks.length) return;
      const id = next++;
      worker.postMessage({ kind, id, task: tasks[id] } satisfies WorkerRequest);
    };
    options.progress?.(0, tasks.length);
    try {
      for (let i = 0; i < Math.min(nifiConcurrency(), tasks.length); i++) {
        const worker =
          options.createWorker?.() ??
          new Worker(new URL("./nifiWorker.ts", import.meta.url), {
            type: "module",
          });
        workers.push(worker);
        worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
          if (settled) return;
          const { id, result, error } = event.data;
          if (error) {
            fail(new Error(error));
            return;
          }
          output[id] = result as R;
          done++;
          options.progress?.(done, tasks.length);
          if (done === tasks.length) {
            settled = true;
            cleanup();
            resolve(output);
          } else dispatch(worker);
        };
        worker.onerror = (event) =>
          fail(new Error(event.message || "后台解析线程异常"));
        worker.onmessageerror = () =>
          fail(new Error("后台解析线程数据传输失败"));
        worker.postMessage({ kind: "init", init } satisfies WorkerRequest);
        dispatch(worker);
      }
    } catch (error) {
      fail(error instanceof Error ? error : new Error(String(error)));
    }
  });
}
export async function parseNifiParallel(
  entries: ParseTask[],
  format: WorkerInit["format"],
  options: Parameters<typeof runNifiTasks>[3] = {},
): Promise<NifiSource[]> {
  return runNifiTasks<NifiSource>("parse", entries, { format }, options);
}
export function matchesTrain(actual: string, target: string): boolean {
  try {
    return (
      normalizeTrain(actual.replace(/^0+(?=\d)/, "")) === normalizeTrain(target)
    );
  } catch {
    return false;
  }
}
export function queryTasks(
  sources: NifiSource[],
  train: string,
  vidCount: number,
  frameSerialIds?: number | readonly number[],
): QueryTask[] {
  const target = normalizeTrain(train);
  const wantedSerials =
    frameSerialIds === undefined
      ? undefined
      : typeof frameSerialIds === "number"
        ? new Set([frameSerialIds])
        : frameSerialIds.length
          ? new Set(frameSerialIds)
          : undefined;
  const tasks: QueryTask[] = [];
  const chunkSize = Math.max(
    1,
    Math.min(32, Math.floor(20000 / Math.max(1, vidCount))),
  );
  let framesCount = 0;
  sources.forEach((source, sourceIndex) => {
    const frames = source.frames.flatMap((frame, frameIndex) =>
      matchesTrain(frame.train, target) &&
      (!wantedSerials || wantedSerials.has(frame.frameSerialId))
        ? [{ frame, frameIndex }]
        : [],
    );
    framesCount += frames.length;
    if (framesCount * vidCount > 250000)
      throw new Error("查询结果超过 250000 行，请减少 VID 或分批导入文件。");
    for (let i = 0; i < frames.length; i += chunkSize)
      tasks.push({
        sourceIndex,
        name: source.name,
        frames: frames.slice(i, i + chunkSize),
      });
  });
  if (!framesCount) {
    const serialList = wantedSerials ? [...wantedSerials] : [];
    const serialNotice = serialList.length
      ? `、帧序列号 ${serialList.join(" / ")}（包 ID ${serialList.map((n) => n + 1).join(" / ")}）`
      : "";
    throw new Error(`导入文件中没有车号 ${target}${serialNotice} 的有效报文。`);
  }
  return tasks;
}
export async function queryNifiParallel(
  sources: NifiSource[],
  signals: Pma8tSignal[],
  vids: string[],
  train: string,
  options: NonNullable<Parameters<typeof runNifiTasks>[3]> & {
    frameSerialIds?: number | readonly number[];
  } = {},
): Promise<NifiBatchResult[]> {
  const tasks = queryTasks(sources, train, vids.length, options.frameSerialIds);
  const wanted = new Set(vids);
  const results = await runNifiTasks<NifiBatchResult[]>(
    "query",
    tasks,
    { signals: signals.filter((s) => wanted.has(s.id)), vids },
    options,
  );
  return results.flat();
}
