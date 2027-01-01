export type SceneIntent = {
  kind: "page" | "area" | "project";
  direction: 1 | -1;
};
export function sceneScope(intent: SceneIntent | null) {
  return intent?.kind === "page" ? "content" : "workspace";
}
export type SceneLocation = {
  area: "picker" | "configuration" | "sending";
  page: string;
};
const areas = ["picker", "configuration", "sending"];
const pages: Record<string, string[]> = {
  configuration: [
    "project",
    "connections",
    "workbench",
    "review",
    "templates",
    "diff",
    "nifi",
    "tools",
  ],
  sending: [
    "console",
    "cases",
    "suites",
    "values",
    "events",
    "history",
    "diff",
    "nifi",
    "tools",
  ],
};
export function sceneIntent(
  from: SceneLocation,
  to: SceneLocation,
): SceneIntent | null {
  if (from.area === to.area && from.page === to.page) return null;
  if (from.area !== to.area)
    return {
      kind: from.area === "picker" || to.area === "picker" ? "project" : "area",
      direction: areas.indexOf(to.area) > areas.indexOf(from.area) ? 1 : -1,
    };
  return {
    kind: "page",
    direction:
      (pages[to.area]?.indexOf(to.page) ?? 0) >=
      (pages[from.area]?.indexOf(from.page) ?? 0)
        ? 1
        : -1,
  };
}

// Critically damped response: a decisive first movement followed by a quiet settle.
export function springProgress(time: number) {
  const t = Math.max(0, Math.min(1, time));
  const response = (x: number) => 1 - (1 + 9 * x) * Math.exp(-9 * x);
  return response(t) / response(1);
}
const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
export function transformMatrix(value: string): number[] | null {
  if (value === "none") return [...identity];
  const match = /^(matrix3d|matrix)\(([^)]+)\)$/.exec(value);
  if (!match) return null;
  const numbers = match[2].split(",").map(Number);
  if (!numbers.every(Number.isFinite)) return null;
  if (match[1] === "matrix3d" && numbers.length === 16) return numbers;
  if (match[1] === "matrix" && numbers.length === 6)
    return [
      numbers[0],
      numbers[1],
      0,
      0,
      numbers[2],
      numbers[3],
      0,
      0,
      0,
      0,
      1,
      0,
      numbers[4],
      numbers[5],
      0,
      1,
    ];
  return null;
}
export type Presentation = { transform: string; opacity: number };
export function settleFrames(pose: Presentation): Keyframe[] {
  const matrix = transformMatrix(pose.transform);
  return Array.from({ length: 37 }, (_, index) => {
    const t = index / 36,
      p = springProgress(t);
    return {
      offset: t,
      transform: matrix
        ? `matrix3d(${matrix.map((value, i) => value + (identity[i] - value) * p).join(",")})`
        : "none",
      opacity: pose.opacity + (1 - pose.opacity) * p,
    };
  });
}
export type NativeSceneTransition = {
  ready: Promise<unknown>;
  finished: Promise<unknown>;
  skipTransition: () => void;
};
export type ScenePlayback = { finished: Promise<unknown>; cancel: () => void };
export type SceneMotionHost<S> = {
  reduced: () => boolean;
  capture: (preserveSurface: boolean) => S;
  commit: (update: () => void) => void;
  animate: (snapshot: S, intent: SceneIntent, native: boolean) => ScenePlayback;
  release: (snapshot: S) => void;
  settled: () => void;
  native?: (update: () => void, intent: SceneIntent) => NativeSceneTransition;
};
type Transaction<S> = {
  snapshot: S;
  commit: () => void;
  committed: boolean;
  playback?: ScenePlayback;
  native?: NativeSceneTransition;
};

// Navigation owns cancellation; no timer is allowed to commit an obsolete route.
export class SceneMotionController<S> {
  private transaction: Transaction<S> | null = null;
  get running() {
    return this.transaction !== null;
  }
  constructor(private host: SceneMotionHost<S>) {}
  navigate(update: () => void, intent: SceneIntent | null) {
    const reduced = this.host.reduced();
    const snapshot = this.host.capture(
      !this.host.native && !reduced && !!intent,
    );
    this.cancel();
    const tx: Transaction<S> = {
      snapshot,
      committed: false,
      commit: () => {
        if (this.transaction !== tx || tx.committed) return;
        tx.committed = true;
        this.host.commit(update);
      },
    };
    this.transaction = tx;
    if (reduced || !intent) {
      tx.commit();
      this.complete(tx);
      return;
    }
    const play = (native: boolean) => {
      if (this.transaction !== tx) return;
      try {
        tx.playback = this.host.animate(snapshot, intent, native);
        void Promise.all([
          tx.playback.finished,
          ...(native && tx.native ? [tx.native.finished] : []),
        ]).then(
          () => this.complete(tx),
          () => this.complete(tx),
        );
      } catch {
        if (native) {
          tx.native?.skipTransition();
          play(false);
        } else this.complete(tx);
      }
    };
    if (this.host.native) {
      try {
        tx.native = this.host.native(tx.commit, intent);
        void tx.native.finished.catch(() => {});
        void tx.native.ready.then(
          () => play(true),
          () => {
            if (this.transaction !== tx) return;
            tx.native?.skipTransition();
            tx.commit();
            play(false);
          },
        );
        return;
      } catch {
        /* Native setup can fail before its update callback. Commit exactly once. */
      }
    }
    tx.commit();
    play(false);
  }
  finishImmediately() {
    const tx = this.transaction;
    if (!tx) return;
    tx.commit();
    this.complete(tx);
  }
  private complete(tx: Transaction<S>) {
    if (this.transaction !== tx) return;
    this.transaction = null;
    tx.playback?.cancel();
    tx.native?.skipTransition();
    this.host.release(tx.snapshot);
    this.host.settled();
  }
  cancel() {
    const tx = this.transaction;
    if (!tx) return;
    this.transaction = null;
    tx.playback?.cancel();
    tx.native?.skipTransition();
    this.host.release(tx.snapshot);
  }
}
