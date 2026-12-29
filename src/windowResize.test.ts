import { afterEach, describe, expect, it, vi } from "vitest";
import { installResizeGuard } from "./windowResize";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
describe("live window resize", () => {
  it("settles an old theme snapshot once, holds the guard through a resize burst and cleans up", () => {
    vi.useFakeTimers();
    const attributes = new Set<string>();
    vi.stubGlobal("document", {
      documentElement: {
        hasAttribute: (key: string) => attributes.has(key),
        setAttribute: (key: string) => attributes.add(key),
        removeAttribute: (key: string) => attributes.delete(key),
      },
    });
    const events = new EventTarget();
    vi.stubGlobal("window", events);
    const finish = vi.fn(),
      dispose = installResizeGuard(finish);
    events.dispatchEvent(new Event("resize"));
    vi.advanceTimersByTime(120);
    events.dispatchEvent(new Event("resize"));
    vi.advanceTimersByTime(120);
    expect(attributes.has("data-window-resizing")).toBe(true);
    expect(finish).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(30);
    expect(attributes.size).toBe(0);
    events.dispatchEvent(new Event("resize"));
    expect(finish).toHaveBeenCalledTimes(2);
    dispose();
    events.dispatchEvent(new Event("resize"));
    expect(attributes.size).toBe(0);
    expect(finish).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });
});
