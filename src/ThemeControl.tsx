import { changeLanguage, useLanguage, translate as tr } from "./language";
import { Languages, Moon, Sun } from "lucide-react";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { resolvedTheme, useTheme } from "./theme";
import { Button } from "@/components/ui/button";

function subscribeSystemTheme(update: () => void) {
  const media = matchMedia("(prefers-color-scheme: dark)");
  media.addEventListener("change", update);
  return () => media.removeEventListener("change", update);
}
const systemDark = () => matchMedia("(prefers-color-scheme: dark)").matches;

export default function ThemeControl() {
  const { mode, change } = useTheme();
  const prefersDark = useSyncExternalStore(
    subscribeSystemTheme,
    systemDark,
    () => false,
  );
  const dark = resolvedTheme(mode, prefersDark) === "dark";
  const pending = useRef<"light" | "dark" | null>(null);
  useEffect(() => {
    pending.current = null;
  }, [dark]);
  const language = useLanguage();
  const action = dark ? tr("切换到白天模式") : tr("切换到暗黑模式");
  const Icon = dark ? Moon : Sun;
  return (
    <div className="theme-control">
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="h-9 w-9 p-0"
        lang={language === "en" ? "zh-CN" : "en"}
        aria-label={language === "en" ? "切换到中文" : "Switch to English"}
        title={language === "en" ? "切换到中文" : "Switch to English"}
        onClick={() => changeLanguage(language === "en" ? "zh-CN" : "en")}
      >
        <Languages className="size-[18px]" aria-hidden="true" />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="h-9 w-9 p-0"
        aria-label={action}
        title={action}
        onClick={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          const next =
            (pending.current ?? (dark ? "dark" : "light")) === "dark"
              ? "light"
              : "dark";
          pending.current = next;
          change(next, {
            x: rect.left + rect.width / 2,
            y: rect.top + rect.height / 2,
          });
        }}
      >
        <Icon className="size-[18px]" aria-hidden="true" />
      </Button>
    </div>
  );
}
