import { expect, it, vi } from "vitest";
import { renderToString } from "react-dom/server";
import App from "./App";
import { changeLanguage, translate } from "./language";

it("switches both app areas and stores only the language preference", () => {
  const setItem = vi.fn();
  vi.stubGlobal("localStorage", { setItem, getItem: () => null });
  try {
    changeLanguage("en");
    expect(setItem.mock.calls).toEqual([["sendp.language", "en"]]);
    const html = renderToString(<App />);
    expect(html).toContain("Choose a project");
    expect(html).toContain("Project overview");
    expect(html).toContain("Send console");
    expect(html).toContain('aria-label="切换到中文"');
    expect(html).toContain("lucide-languages");
    expect(translate("自定义项目名称")).toBe("自定义项目名称");
    changeLanguage("zh-CN");
    const zhHtml = renderToString(<App />);
    expect(zhHtml).toContain("选择你的联调项目");
    expect(zhHtml).toContain('aria-label="Switch to English"');
    expect(zhHtml).toContain("lucide-languages");
  } finally {
    vi.unstubAllGlobals();
    changeLanguage("zh-CN");
  }
});
