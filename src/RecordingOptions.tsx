import { translate as tr } from "./language";
import { useState, useEffect } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { Button } from "@/components/ui/button";
type Options = { enabled: boolean; directory: string; error: string };
export function useRecordingOptions() {
  const [options, setOptions] = useState<Options>({
    enabled: false,
    directory: "",
    error: "",
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!isTauri() || busy) return;
    let active = true;
    const read = () =>
      invoke<Options>("history_log_options")
        .then((o) => {
          if (active)
            setOptions((old) =>
              old.enabled === o.enabled &&
              old.directory === o.directory &&
              old.error === o.error
                ? old
                : o,
            );
        })
        .catch((e) => {
          if (active) setError(String(e));
        });
    void read();
    const timer = setInterval(read, 5000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [busy]);
  async function change(enabled: boolean, choose: boolean) {
    setBusy(true);
    setError("");
    try {
      setOptions(
        await invoke<Options>("configure_history_log", { enabled, choose }),
      );
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  return { options, busy, error, change };
}
export function RecordingControl({
  recording,
}: {
  recording: ReturnType<typeof useRecordingOptions>;
}) {
  const { options, busy, error, change } = recording;
  return (
    <div className="history-toolbar">
      <Button
        variant="outline"
        aria-pressed={options.enabled}
        disabled={busy || !isTauri()}
        onClick={() =>
          void change(!options.enabled, !options.enabled && !options.directory)
        }
      >
        {options.enabled ? tr("停止记录") : tr("开始记录")}
      </Button>
      {options.directory && (
        <>
          <span>
            {tr("日志目录")} {options.directory}
          </span>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => void change(options.enabled, true)}
          >
            {tr("更改目录")}
          </Button>
        </>
      )}
      <span>{tr("每 200 MB 分卷，按本地日期归档为 ZIP。")}</span>
      {(error || options.error) && (
        <span role="alert">{error || options.error}</span>
      )}
    </div>
  );
}
