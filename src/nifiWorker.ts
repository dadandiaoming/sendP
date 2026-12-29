import { queryNifiSignals, signalIndex } from "./nifiDecoder";
import { parsePacketSource } from "./packetImport";
import type { NifiBatchResult } from "./nifiDecoder";
import type {
  ParseTask,
  QueryTask,
  WorkerInit,
  WorkerRequest,
  WorkerResponse,
} from "./nifiParallel";
let init: WorkerInit = {};
let index = signalIndex([]);
const workerScope = self as unknown as {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage: (response: WorkerResponse) => void;
};
workerScope.onmessage = (event) => {
  const request = event.data;
  if (request.kind === "init") {
    init = request.init;
    index = signalIndex(init.signals ?? []);
    return;
  }
  try {
    if (request.kind === "parse") {
      workerScope.postMessage({
        id: request.id,
        result: parsePacketSource(request.task as ParseTask, init.format),
      });
    } else {
      const task = request.task as QueryTask;
      const result: NifiBatchResult[] = task.frames.flatMap(
        ({ frame, frameIndex }) =>
          queryNifiSignals(frame, index, init.vids ?? []).map((r) => ({
            ...r,
            sourceIndex: task.sourceIndex,
            fileName: task.name,
            frameIndex,
            frameSerialId: frame.frameSerialId,
            packageId: frame.packageId,
            train: frame.train,
          })),
      );
      workerScope.postMessage({ id: request.id, result });
    }
  } catch (error) {
    workerScope.postMessage({
      id: request.id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
};
