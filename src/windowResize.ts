// A resize must not animate an old viewport snapshot or interpolate grid widths.
export function installResizeGuard(finishThemeReveal: () => void) {
  let idle: ReturnType<typeof setTimeout> | undefined;
  const root = document.documentElement;
  const resize = () => {
    if (!root.hasAttribute("data-window-resizing")) {
      root.setAttribute("data-window-resizing", "");
      finishThemeReveal();
    }
    clearTimeout(idle);
    idle = setTimeout(() => root.removeAttribute("data-window-resizing"), 150);
  };
  window.addEventListener("resize", resize, { passive: true });
  return () => {
    window.removeEventListener("resize", resize);
    clearTimeout(idle);
    root.removeAttribute("data-window-resizing");
  };
}
