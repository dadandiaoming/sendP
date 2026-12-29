import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";

// Match --page and the native appearance; keep the system title bar and decorations.
const backgrounds = { light: "#f1efe9", dark: "#12110e" };
let requested: string | undefined;
let pending = Promise.resolve();

export function syncWindowBackground(
  theme: "light" | "dark",
  followSystem = false,
) {
  if (!isTauri()) return;
  const color = backgrounds[theme];
  const key = `${theme}:${followSystem}`;
  if (requested === key) return;
  requested = key;
  // Serialize the window + webview IPC pair so rapid toggles cannot finish stale.
  pending = pending
    .then(async () => {
      const window = getCurrentWebviewWindow();
      await window.setTheme(followSystem ? null : theme);
      await window.setBackgroundColor(color);
    })
    .catch((error) => {
      if (requested === key) requested = undefined;
      console.warn("Unable to sync native window background", error);
    });
}
