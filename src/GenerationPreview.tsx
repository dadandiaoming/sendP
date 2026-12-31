import { translate as tr } from "./language";
import { useEffect, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { Button } from "@/components/ui/button";
import type { Connection, Packet, Template } from "./types";
import type { CaseSignal, SendCase } from "./projectModel";
import {
  actualSignalValue,
  buildCasePayload,
  buildKafkaCasePayload,
} from "./projectModel";
import { previewFrames } from "./simulation";

type Result = {
  frames: ReturnType<typeof previewFrames>;
  rows: { name: string; values: string[] }[];
  train?: string;
};

export default function GenerationPreview({
  template,
  item,
  signals,
  ready,
  kafkaMode = false,
  connection,
}: {
  template?: Template;
  item: SendCase;
  signals: CaseSignal[];
  ready: boolean;
  kafkaMode?: boolean;
  connection?: Pick<Connection, "kafkaProjectId">;
}) {
  const [result, setResult] = useState<Result>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const epoch = useRef(0);
  useEffect(() => {
    setResult(undefined);
    setError("");
    setBusy(false);
    return () => {
      epoch.current++;
    };
  }, [item, template, signals, kafkaMode]);
  async function generate() {
    if (!template || busy) return;
    const job = ++epoch.current;
    setBusy(true);
    setError("");
    setResult(undefined);
    try {
      if (!isTauri()) throw new Error("生成预览需要桌面端。");
      const useKafka = kafkaMode || !!template.signalTable?.fullTable;
      const payload = useKafka
        ? buildKafkaCasePayload(template, item, signals, connection)
        : buildCasePayload(template, item, signals);
      const observed = signals.filter(
        (s) => item.generators?.[s.key] || item.scenario?.tracks[s.key],
      );
      const rows = observed.map((s) => ({
        name: s.name,
        values: [] as string[],
      }));
      const frames = previewFrames(item);
      for (const { iteration, elapsedMs } of frames) {
        if (useKafka) {
          const bytes = await invoke<number[]>("preview_payload", {
            payload: {
              ...payload,
              packet: { ...payload.packet, iteration, elapsedMs },
            },
            sequence: iteration,
          });
          if (job !== epoch.current) return;
          observed.forEach((s, i) =>
            rows[i].values.push(actualSignalValue(bytes, { spans: [] }, s)),
          );
        } else {
          const packet = await invoke<Packet>("build_packet", {
            request: { ...payload.packet, iteration, elapsedMs },
            suffix: "",
          });
          if (job !== epoch.current) return;
          observed.forEach((s, i) =>
            rows[i].values.push(actualSignalValue(packet.bytes, packet, s)),
          );
        }
      }
      setResult({
        frames,
        rows,
        train: item.fleet ? payload.packet.variables.trainNumber : undefined,
      });
    } catch (e) {
      if (job === epoch.current) setError(String(e));
    } finally {
      if (job === epoch.current) setBusy(false);
    }
  }
  const scene = item.scenario;
  return (
    <>
      <Button
        variant="outline"
        size="sm"
        onClick={() => void generate()}
        disabled={
          busy ||
          !ready ||
          !(
            Object.keys(item.generators ?? {}).length ||
            Object.keys(scene?.tracks ?? {}).length
          )
        }
      >
        {busy ? tr("生成中…") : scene ? tr("预览各阶段") : tr("预览 3 帧")}
      </Button>
      {error && (
        <span role="alert" className="simulation-warning">
          {error}
        </span>
      )}
      {result && (
        <div className="generation-preview" aria-live="polite">
          <p>
            {result.train && `列车 ${result.train} · `}
            {scene
              ? tr("取首轮各阶段按发送间隔计算的最后一帧。")
              : tr("预览帧序号为 0、1、2。")}
            {tr("仅在本机组包，随机和时间值可能与实际发送不同。")}
          </p>
          <table className="console-table">
            <thead>
              <tr>
                <th>{tr("信号")}</th>
                {result.frames.map((frame, index) => (
                  <th key={index}>
                    {frame.label}
                    {scene && (
                      <small>
                        {tr("帧")} {frame.iteration} · {frame.elapsedMs} ms
                      </small>
                    )}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {result.rows.map((row, i) => (
                <tr key={i}>
                  <td>{row.name}</td>
                  {row.values.map((value, j) => (
                    <td key={j}>{value}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
