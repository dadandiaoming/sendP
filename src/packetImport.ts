import { parseNifiSources } from "./nifiDecoder";
import type { NifiSource } from "./nifiDecoder";
import { isCaptureFile, parseCapture } from "./pcapDecoder";
import type { ParseTask, WorkerInit } from "./nifiParallel";
export function parsePacketSource(
  entry: ParseTask,
  format: WorkerInit["format"] = "auto",
): NifiSource {
  try {
    if (entry.error) throw new Error(entry.error);
    if (
      format === "pcap" ||
      isCaptureFile(entry.bytes) ||
      /\.(?:pcap|pcapng|cap)$/i.test(entry.name)
    )
      return parseCapture(entry.name, entry.bytes);
    return parseNifiSources([entry], format)[0];
  } catch (error) {
    return { name: entry.name, frames: [], error: (error as Error).message };
  }
}
