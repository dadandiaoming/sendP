import { afterEach, expect, it, vi } from "vitest";
const native = vi.hoisted(() => ({
  available: false,
  set: vi.fn(),
  theme: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => native.available }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({
    setBackgroundColor: native.set,
    setTheme: native.theme,
  }),
}));
afterEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
});
it("leaves browser previews free of native IPC", async () => {
  native.available = false;
  const { syncWindowBackground } = await import("./windowSurface");
  syncWindowBackground("dark");
  await Promise.resolve();
  expect(native.set).not.toHaveBeenCalled();
});
it("deduplicates and serializes native background changes across fast theme toggles", async () => {
  native.available = true;
  let finish!: () => void;
  native.set
    .mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    )
    .mockResolvedValue(undefined);
  const { syncWindowBackground } = await import("./windowSurface");
  syncWindowBackground("dark");
  syncWindowBackground("dark");
  syncWindowBackground("light");
  await vi.waitFor(() => expect(native.set.mock.calls).toEqual([["#12110e"]]));
  expect(native.theme.mock.calls).toEqual([["dark"]]);
  finish();
  await vi.waitFor(() =>
    expect(native.set.mock.calls).toEqual([["#12110e"], ["#f1efe9"]]),
  );
});

it("restores system appearance even when the resolved page color has not changed", async () => {
  native.available = true;
  native.set.mockResolvedValue(undefined);
  const { syncWindowBackground } = await import("./windowSurface");
  syncWindowBackground("dark");
  syncWindowBackground("dark", true);
  await vi.waitFor(() => expect(native.set).toHaveBeenCalledTimes(2));
  expect(native.theme.mock.calls).toEqual([["dark"], [null]]);
});
