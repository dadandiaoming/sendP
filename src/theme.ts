import { syncWindowBackground } from "./windowSurface";
import { useEffect, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
export type ThemeMode = "light" | "dark" | "system";
const key = "sendp.theme.v1",
  changed = "sendp-theme-change";
let sessionMode: ThemeMode | undefined;
let finishThemeSwitch: number | undefined;
let themeTransition: ViewTransition | undefined;
let themeRequest = 0;
type ThemeOrigin = { x: number; y: number };

export function revealTheme(
  mode: ThemeMode,
  commit: () => void,
  origin?: ThemeOrigin,
) {
  const request = ++themeRequest;
  themeTransition?.skipTransition();
  themeTransition = undefined;
  const root = document.documentElement;
  root.removeAttribute("data-theme-reveal");
  const value = resolvedTheme(
    mode,
    matchMedia("(prefers-color-scheme: dark)").matches,
  );
  if (
    !document.startViewTransition ||
    root.hasAttribute("data-window-resizing") ||
    matchMedia("(prefers-reduced-motion: reduce)").matches ||
    root.dataset.theme === value
  ) {
    commit();
    return;
  }
  const control = document.querySelector<HTMLElement>(
    ".theme-control:has(button):not([hidden]) button",
  );
  const rect = control?.getBoundingClientRect();
  const x =
    origin?.x ?? (rect?.width ? rect.left + rect.width / 2 : innerWidth / 2);
  const y = origin?.y ?? (rect?.height ? rect.top + rect.height / 2 : 32);
  const radius = Math.hypot(
    Math.max(x, innerWidth - x),
    Math.max(y, innerHeight - y),
  );
  const dark = value === "dark";
  root.dataset.themeReveal = value;
  let committed = false;
  const update = () => {
    if (request !== themeRequest || committed) return;
    committed = true;
    flushSync(commit);
  };
  let transition: ViewTransition;
  try {
    transition = document.startViewTransition(update);
  } catch {
    root.removeAttribute("data-theme-reveal");
    update();
    return;
  }
  themeTransition = transition;
  void transition.ready
    .then(async () => {
      if (request !== themeRequest) return;
      const clips = [
        `circle(${radius}px at ${x}px ${y}px)`,
        `circle(0px at ${x}px ${y}px)`,
      ];
      await root.animate(
        { clipPath: clips },
        {
          duration: 400,
          easing: "ease-in",
          direction: dark ? "normal" : "reverse",
          pseudoElement: dark
            ? "::view-transition-old(root)"
            : "::view-transition-new(root)",
        },
      ).finished;
    })
    .catch(() => {
      // Skipped/unsupported snapshot animations still commit the selected theme.
      update();
    });
  void transition.finished
    .catch(() => {})
    .finally(() => {
      if (request === themeRequest) {
        root.removeAttribute("data-theme-reveal");
        themeTransition = undefined;
      }
    });
}
export function finishThemeReveal() {
  themeTransition?.skipTransition();
}

export function readTheme(): ThemeMode {
  try {
    const v = localStorage.getItem(key);
    return v === "light" || v === "dark" ? v : "system";
  } catch {
    return "system";
  }
}
export function resolvedTheme(mode: ThemeMode, dark: boolean) {
  return mode === "system" ? (dark ? "dark" : "light") : mode;
}
export function applyTheme(
  mode: ThemeMode,
  dark = matchMedia("(prefers-color-scheme: dark)").matches,
) {
  const value = resolvedTheme(mode, dark);
  const root = document.documentElement;
  const switching = root.dataset.theme && root.dataset.theme !== value;
  if (switching) {
    if (finishThemeSwitch !== undefined)
      cancelAnimationFrame(finishThemeSwitch);
    root.setAttribute("data-theme-switching", "");
  }
  root.dataset.theme = value;
  root.style.colorScheme = value;
  syncWindowBackground(value, mode === "system");
  root.classList.toggle("dark", value === "dark");
  if (switching) {
    // Commit the new palette while control transitions are suppressed. Restore
    // normal hover/layout transitions after the themed frame has been painted.
    getComputedStyle(document.body).color;
    finishThemeSwitch = requestAnimationFrame(() => {
      finishThemeSwitch = requestAnimationFrame(() => {
        root.removeAttribute("data-theme-switching");
        finishThemeSwitch = undefined;
      });
    });
  }
}
const snapshot = () => (sessionMode ??= readTheme());
function subscribe(listener: () => void) {
  const storage = (event: StorageEvent) => {
    if (event.key === key || event.key === null) {
      sessionMode = readTheme();
      applyTheme(sessionMode);
      listener();
    }
  };
  window.addEventListener(changed, listener);
  window.addEventListener("storage", storage);
  return () => {
    window.removeEventListener(changed, listener);
    window.removeEventListener("storage", storage);
  };
}
export function useTheme() {
  const mode = useSyncExternalStore(
    subscribe,
    snapshot,
    () => "system" as ThemeMode,
  );
  useEffect(() => {
    const media = matchMedia("(prefers-color-scheme: dark)");
    const update = () => applyTheme(snapshot(), media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [mode]);
  function change(value: ThemeMode, origin?: ThemeOrigin) {
    revealTheme(
      value,
      () => {
        sessionMode = value;
        applyTheme(value);
        try {
          localStorage.setItem(key, value);
        } catch {
          /* Keep the preference for the current session. */
        }
        window.dispatchEvent(new Event(changed));
      },
      origin,
    );
  }
  return { mode, change };
}
