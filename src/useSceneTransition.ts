import { useEffect, useLayoutEffect, useRef } from "react";
import { flushSync } from "react-dom";
import { SceneMotionController, settleFrames, sceneScope } from "./sceneMotion";
import type { Presentation, SceneIntent, SceneMotionHost } from "./sceneMotion";

type Bounds = { left: number; top: number; width: number; height: number };
type Snapshot = {
  cursor?: Bounds;
  pose?: Presentation;
};
function bounds(element: Element | null): Bounds | undefined {
  if (!element) return;
  const rect = element.getBoundingClientRect();
  if (rect.width > 0 && rect.height > 0)
    return {
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
    };
}
function syncCursor() {
  const menu = document.querySelector<HTMLElement>(".area-menu");
  const cursor = menu?.querySelector<HTMLElement>(".nav-active-cursor");
  const button = menu?.querySelector<HTMLElement>(".nav-item.active");
  const buttonBox = bounds(button ?? null);
  const box = buttonBox
    ? {
        left: buttonBox.left + 3,
        top: buttonBox.top + (buttonBox.height - 26) / 2,
        width: 4,
        height: 26,
      }
    : undefined;
  const menuBox = bounds(menu);
  if (!cursor || !box || !menuBox || !menu) return;
  const x = box.left - menuBox.left + menu.scrollLeft,
    y = box.top - menuBox.top + menu.scrollTop;
  Object.assign(cursor.style, {
    width: `${box.width}px`,
    height: `${box.height}px`,
    transform: `translate3d(${x}px,${y}px,0)`,
    opacity: "1",
  });
  return { cursor, box, x, y };
}

export function useSceneTransition() {
  const scene = useRef<HTMLDivElement>(null);
  const scope = useRef<"content" | "workspace">("content");
  const controller = useRef<SceneMotionController<Snapshot> | null>(null);
  const live = useRef<HTMLElement | null>(null);
  const focusOrigin = useRef<Element | null>(null);
  const visibleScene = () => {
    const shell = document.querySelector<HTMLElement>(
      ".app-shell:not([hidden])",
    );
    return shell
      ? scope.current === "workspace"
        ? shell
        : scene.current
      : document.querySelector<HTMLElement>(".project-picker");
  };
  function createController() {
    const host: SceneMotionHost<Snapshot> = {
      reduced: () => matchMedia("(prefers-reduced-motion: reduce)").matches,
      capture: () => {
        focusOrigin.current = document.activeElement;
        const node = visibleScene();
        let pose: Presentation | undefined;
        if (controller.current?.running && live.current === node && node) {
          const style = getComputedStyle(node);
          pose = { transform: style.transform, opacity: Number(style.opacity) };
        }
        return {
          cursor: bounds(document.querySelector(".nav-active-cursor")),
          pose,
        };
      },
      commit: (update) => {
        flushSync(update);
        window.scrollTo(0, 0);
        syncCursor();
      },
      animate: (snapshot, intent) => {
        const node = visibleScene();
        if (!node) return { finished: Promise.resolve(), cancel() {} };
        live.current = node;
        document.documentElement.dataset.sceneMotion = intent.kind;
        const animations: Animation[] = [];
        const duration = 320;
        const play = (
          target: Element,
          frames: Keyframe[],
          options: KeyframeAnimationOptions = {},
        ) => {
          if (typeof target.animate === "function")
            animations.push(
              target.animate(frames, {
                duration,
                easing: "cubic-bezier(.2,.75,.25,1)",
                fill: "both",
                ...options,
              }),
            );
        };
        try {
          play(
            node,
            snapshot.pose
              ? settleFrames(snapshot.pose)
              : [
                  {
                    opacity: 0.72,
                    transform: `translateX(${intent.direction * 8}px)`,
                  },
                  { opacity: 1, transform: "none" },
                ],
          );
          // Only the active marker moves for a menu change. The rail never transforms.
          const nav = syncCursor();
          if (intent.kind === "page" && nav && snapshot.cursor) {
            const delta = snapshot.cursor.top - nav.box.top;
            play(
              nav.cursor,
              [
                { transform: `translate3d(${nav.x}px,${nav.y + delta}px,0)` },
                { transform: `translate3d(${nav.x}px,${nav.y}px,0)` },
              ],
              { duration: 320 },
            );
          }
        } catch (error) {
          animations.forEach((a) => a.cancel());
          throw error;
        }
        return {
          finished: Promise.all(animations.map((a) => a.finished)),
          cancel: () => animations.forEach((a) => a.cancel()),
        };
      },
      release: () => {
        live.current = null;
        delete document.documentElement.dataset.sceneMotion;
      },
      settled: () => {
        syncCursor();
        if (
          document.activeElement === focusOrigin.current ||
          document.activeElement === document.body
        )
          visibleScene()
            ?.querySelector<HTMLElement>("h1")
            ?.focus({ preventScroll: true });
      },
    };
    return new SceneMotionController(host);
  }
  useLayoutEffect(() => {
    if (!controller.current?.running) syncCursor();
  });
  useEffect(() => {
    const preference = matchMedia("(prefers-reduced-motion: reduce)");
    const finish = () => {
      controller.current?.finishImmediately();
      syncCursor();
    };
    const preferenceChanged = () => {
      if (preference.matches) finish();
    };
    preference.addEventListener("change", preferenceChanged);
    window.addEventListener("resize", finish);
    window.addEventListener("wheel", finish, { passive: true });
    window.addEventListener("touchmove", finish, { passive: true });
    return () => {
      preference.removeEventListener("change", preferenceChanged);
      window.removeEventListener("resize", finish);
      window.removeEventListener("wheel", finish);
      window.removeEventListener("touchmove", finish);
      controller.current?.cancel();
    };
  }, []);
  function transition(
    update: () => void,
    intent: SceneIntent | null = { kind: "page", direction: 1 },
  ) {
    scope.current = sceneScope(intent);
    if (!controller.current) controller.current = createController();
    controller.current.navigate(update, intent);
  }
  return { scene, transition };
}
