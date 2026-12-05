import { describe, expect, it, vi } from "vitest";
import {
  SceneMotionController,
  sceneIntent,
  settleFrames,
  springProgress,
  transformMatrix,
} from "./sceneMotion";
import type { NativeSceneTransition, SceneMotionHost } from "./sceneMotion";

function deferred() {
  let resolve!: (value?: unknown) => void, reject!: (reason?: unknown) => void;
  const promise = new Promise<unknown>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}
const flush = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};
const intent = { kind: "area", direction: 1 } as const;
function setup(native = false) {
  let state = "initial",
    id = 0;
  const order: string[] = [];
  const plays: ReturnType<typeof deferred>[] = [];
  const natives: {
    update: () => void;
    ready: ReturnType<typeof deferred>;
    finished: ReturnType<typeof deferred>;
    skipTransition: ReturnType<typeof vi.fn>;
  }[] = [];
  const host: SceneMotionHost<{ id: number }> = {
    reduced: vi.fn(() => false),
    capture: vi.fn(() => {
      order.push("capture");
      return { id: ++id };
    }),
    commit: vi.fn((fn) => fn()),
    release: vi.fn(),
    settled: vi.fn(),
    animate: vi.fn(() => {
      const completion = deferred();
      plays.push(completion);
      return {
        finished: completion.promise,
        cancel: () => order.push("cancel"),
      };
    }),
  };
  if (native)
    host.native = vi.fn((update) => {
      const entry = {
        update,
        ready: deferred(),
        finished: deferred(),
        skipTransition: vi.fn(),
      };
      natives.push(entry);
      return {
        ready: entry.ready.promise,
        finished: entry.finished.promise,
        skipTransition: entry.skipTransition,
      } satisfies NativeSceneTransition;
    });
  const controller = new SceneMotionController(host);
  return {
    host,
    controller,
    order,
    plays,
    natives,
    state: () => state,
    navigate: (value: string) =>
      controller.navigate(() => {
        state = value;
      }, intent),
  };
}

describe("directional, interruptible navigation", () => {
  it("reverses area and menu paths and does not animate the current route again", () => {
    expect(
      sceneIntent(
        { area: "configuration", page: "review" },
        { area: "sending", page: "console" },
      ),
    ).toEqual({ kind: "area", direction: 1 });
    expect(
      sceneIntent(
        { area: "sending", page: "console" },
        { area: "configuration", page: "project" },
      ),
    ).toEqual({ kind: "area", direction: -1 });
    expect(
      sceneIntent(
        { area: "configuration", page: "workbench" },
        { area: "configuration", page: "project" },
      )?.direction,
    ).toBe(-1);
    expect(
      sceneIntent(
        { area: "picker", page: "" },
        { area: "sending", page: "console" },
      )?.kind,
    ).toBe("project");
    expect(
      sceneIntent(
        { area: "sending", page: "cases" },
        { area: "sending", page: "cases" },
      ),
    ).toBeNull();
  });
  it("uses a normalized critically damped response without overshoot or a missing terminal state", () => {
    const samples = Array.from({ length: 101 }, (_, i) =>
      springProgress(i / 100),
    );
    expect(samples[0]).toBe(0);
    expect(samples.at(-1)).toBe(1);
    expect(
      samples.every((v, i) => v >= 0 && v <= 1 && (!i || v >= samples[i - 1])),
    ).toBe(true);
    expect(springProgress(-1)).toBe(0);
    expect(springProgress(2)).toBe(1);
  });
  it("settles from an interrupted presentation matrix instead of restarting at a fixed entrance", () => {
    const pose = {
      transform: "matrix(0.94, 0, 0, 0.94, 42, 15)",
      opacity: 0.62,
    };
    const frames = settleFrames(pose);
    expect(transformMatrix(String(frames[0].transform))?.[12]).toBe(42);
    expect(frames[0].opacity).toBe(0.62);
    expect(transformMatrix(String(frames.at(-1)?.transform))).toEqual(
      transformMatrix("none"),
    );
    expect(frames.at(-1)?.opacity).toBe(1);
    expect(transformMatrix("matrix(garbage)")).toBeNull();
  });
});

describe("interruptible scene navigation", () => {
  it("captures the on-screen presentation before canceling the previous playback", async () => {
    const s = setup();
    s.navigate("first");
    s.navigate("second");
    expect(s.state()).toBe("second");
    expect(s.order.slice(0, 3)).toEqual(["capture", "capture", "cancel"]);
    s.plays[0].resolve();
    await flush();
    expect(s.controller.running).toBe(true);
    s.plays[1].resolve();
    await flush();
    expect(s.controller.running).toBe(false);
    expect(s.host.release).toHaveBeenCalledTimes(2);
  });
  it("never commits a superseded native update callback", async () => {
    const s = setup(true);
    s.navigate("old");
    s.navigate("latest");
    s.natives[0].update();
    s.natives[0].ready.resolve();
    await flush();
    expect(s.state()).toBe("initial");
    s.natives[1].update();
    s.natives[1].ready.resolve();
    await flush();
    expect(s.state()).toBe("latest");
    expect(s.host.animate).toHaveBeenCalledTimes(1);
    s.plays[0].resolve();
    s.natives[1].finished.resolve();
    await flush();
    expect(s.controller.running).toBe(false);
  });
  it("falls back after native readiness failure and commits the update exactly once", async () => {
    const s = setup(true);
    s.navigate("next");
    s.natives[0].ready.reject(new Error("duplicate name"));
    await flush();
    s.natives[0].update();
    expect(s.state()).toBe("next");
    expect(s.host.commit).toHaveBeenCalledTimes(1);
    expect(s.host.animate).toHaveBeenLastCalledWith({ id: 1 }, intent, false);
    s.controller.cancel();
  });
  it("handles synchronous native setup errors without losing navigation", () => {
    const s = setup(true);
    s.host.native = () => {
      throw new Error("unavailable");
    };
    s.navigate("fallback");
    expect(s.state()).toBe("fallback");
    expect(s.host.commit).toHaveBeenCalledTimes(1);
    s.controller.cancel();
  });
  it("commits pending navigation and releases snapshots when reduced motion is enabled mid-transition", async () => {
    const s = setup(true);
    s.navigate("destination");
    s.controller.finishImmediately();
    expect(s.state()).toBe("destination");
    expect(s.controller.running).toBe(false);
    s.natives[0].update();
    s.natives[0].ready.resolve();
    await flush();
    expect(s.host.animate).not.toHaveBeenCalled();
    expect(s.host.commit).toHaveBeenCalledTimes(1);
    expect(s.host.release).toHaveBeenCalledTimes(1);
  });
  it("reduced motion and same-route updates do not start visual transitions", () => {
    const s = setup(true);
    s.host.reduced = () => true;
    s.navigate("quiet");
    expect(s.state()).toBe("quiet");
    expect(s.host.native).not.toHaveBeenCalled();
    expect(s.host.animate).not.toHaveBeenCalled();
    s.host.reduced = () => false;
    s.controller.navigate(() => {}, null);
    expect(s.host.native).not.toHaveBeenCalled();
  });
  it("dispose cancels a pending route without committing it or moving focus", async () => {
    const s = setup(true);
    s.navigate("never");
    s.controller.cancel();
    s.natives[0].update();
    s.natives[0].ready.reject();
    await flush();
    expect(s.state()).toBe("initial");
    expect(s.host.settled).not.toHaveBeenCalled();
    expect(s.host.release).toHaveBeenCalledTimes(1);
  });
});
