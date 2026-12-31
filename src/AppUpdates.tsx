import { translate as tr } from "./language";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Download, LoaderCircle, RefreshCw } from "lucide-react";
import { isTauri } from "@tauri-apps/api/core";
import { check } from "@tauri-apps/plugin-updater";
import type { Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { Button } from "@/components/ui/button";

export default function AppUpdates({
  blocked,
  target,
}: {
  blocked: boolean;
  target: HTMLElement | null;
}) {
  const pending = useRef<Update | null>(null);
  const checking = useRef(false);
  const [version, setVersion] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [isChecking, setIsChecking] = useState(false);
  async function inspect(manual = false) {
    if (!isTauri() || checking.current || pending.current) return;
    checking.current = true;
    setIsChecking(true);
    setStatus("");
    try {
      const next = await check({ timeout: 15000 });
      pending.current = next;
      if (next) setVersion(next.version);
      else if (manual) setStatus(tr("当前已是最新版本"));
    } catch {
      if (manual) setStatus(tr("检查失败，请检查网络或稍后重试"));
    } finally {
      checking.current = false;
      setIsChecking(false);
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
  useEffect(() => {
    if (!status || busy) return;
    const timer = setTimeout(() => setStatus(""), 6000);
    return () => clearTimeout(timer);
  }, [status, busy]);
  if (!isTauri() || !target) return null;
  const label = busy
    ? tr("正在更新应用…")
    : isChecking
      ? tr("正在检查更新…")
      : version
        ? blocked
          ? `${tr("发现新版本 ")}${version}${tr("，请先停止发送任务并保存工作区")}`
          : `${tr("下载更新 ")}${version}${tr(" 并重启，请先保存工作区")}`
        : tr("检查应用更新");
  const Icon =
    busy || isChecking ? LoaderCircle : version ? Download : RefreshCw;
  return createPortal(
    <div className="app-update-control" title={label}>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className={`app-update-button h-9 w-9 p-0${version ? " bg-[var(--tx-bg)] text-[color:var(--online)] hover:bg-[var(--tx-bg)] hover:text-[color:var(--online)]" : ""}`}
        data-update-available={Boolean(version)}
        disabled={busy || isChecking || (Boolean(version) && blocked)}
        aria-label={label}
        aria-busy={busy || isChecking}
        onClick={async () => {
          if (!pending.current) {
            await inspect(true);
            return;
          }
          if (blocked || busy) return;
          setBusy(true);
          try {
            setStatus(tr("正在下载并校验更新…"));
            await pending.current.downloadAndInstall();
            setStatus(tr("安装完成，正在重启…"));
            await relaunch();
          } catch {
            setStatus(tr("更新失败，当前项目配置保留，请稍后重试"));
            setBusy(false);
          }
        }}
      >
        <Icon
          className={`size-[18px]${busy || isChecking ? " animate-spin motion-reduce:animate-none" : ""}`}
          aria-hidden="true"
        />
      </Button>
      <span className="sr-only" role="status">
        {version && !status
          ? `${tr("发现新版本 ")}${version}${tr("，可下载更新")}`
          : ""}
      </span>
      {status && (
        <span className="app-update-status" role="status">
          {status}
        </span>
      )}
    </div>,
    target,
  );
}
