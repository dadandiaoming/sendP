import { useEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { check } from "@tauri-apps/plugin-updater";
import type { Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { Button } from "@/components/ui/button";
export default function AppUpdates({ blocked }: { blocked: boolean }) {
  const pending = useRef<Update | null>(null);
  const checking = useRef(false);
  const [version, setVersion] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  async function inspect(manual = false) {
    if (!isTauri() || checking.current || pending.current) return;
    checking.current = true;
    try {
      const next = await check({ timeout: 15000 });
      pending.current = next;
      if (next) setVersion(next.version);
      else if (manual) setStatus("当前已是最新版本");
    } catch {
      if (manual) setStatus("检查失败，请检查网络或稍后重试");
    } finally {
      checking.current = false;
    }
  }
  useEffect(() => {
    if (!isTauri()) return;
    const timer = setTimeout(() => void inspect(), 5000);
    const interval = setInterval(() => void inspect(), 6 * 60 * 60 * 1000);
    return () => {
      clearTimeout(timer);
      clearInterval(interval);
    };
  }, []);
  if (!isTauri()) return null;
  return (
    <aside
      className="flex flex-wrap items-center gap-3 border-t p-3 text-sm"
      aria-label="应用更新"
    >
      {version ? (
        <>
          <span>发现新版本 {version}，请先停止发送任务并保存工作区。</span>
          <Button
            size="sm"
            disabled={busy || blocked}
            onClick={async () => {
              if (!pending.current || blocked) return;
              setBusy(true);
              try {
                setStatus("正在下载并校验更新…");
                await pending.current.downloadAndInstall();
                setStatus("安装完成，正在重启…");
                await relaunch();
              } catch {
                setStatus("更新失败，当前项目配置保留，请稍后重试");
                setBusy(false);
              }
            }}
          >
            {busy ? "更新中…" : "安装更新并重启"}
          </Button>
        </>
      ) : (
        <Button variant="ghost" size="sm" onClick={() => void inspect(true)}>
          检查应用更新
        </Button>
      )}
      {status && <span role="status">{status}</span>}
    </aside>
  );
}
