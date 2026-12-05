import { describe, expect, it } from "vitest";
import { sceneScope } from "./sceneMotion";
import { resolvedTheme } from "./theme";
describe("navigation scope and theme preferences", () => {
  it("animates the whole workspace on region/project entry, only content on menu entry", () => {
    expect(sceneScope({ kind: "area", direction: 1 })).toBe("workspace");
    expect(sceneScope({ kind: "project", direction: 1 })).toBe("workspace");
    expect(sceneScope({ kind: "page", direction: 1 })).toBe("content");
  });
  it("follows system changes only when system mode is selected", () => {
    expect(resolvedTheme("system", true)).toBe("dark");
    expect(resolvedTheme("system", false)).toBe("light");
    expect(resolvedTheme("dark", false)).toBe("dark");
    expect(resolvedTheme("light", true)).toBe("light");
  });
});
