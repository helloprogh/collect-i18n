import { afterEach, expect, it, vi } from "vitest";
import { browserLaunchOptions } from "./browser.js";

afterEach(() => vi.unstubAllEnvs());

it("honors an explicit executable, and never searches PATH for a project-provided browser", () => {
  vi.stubEnv("COLLECT_I18N_BROWSER_EXECUTABLE", process.execPath);
  expect(browserLaunchOptions("msedge")).toEqual({ executablePath: process.execPath });
  for (const path of ["./browser", "node_modules/.bin/chrome", process.execPath + ".missing"]) {
    vi.stubEnv("COLLECT_I18N_BROWSER_EXECUTABLE", path);
    expect(() => browserLaunchOptions()).toThrow("COLLECT_I18N_BROWSER_EXECUTABLE");
  }
});

it("keeps the selected system channel or a cached Playwright Chromium", () => {
  vi.stubEnv("COLLECT_I18N_BROWSER_EXECUTABLE", "");
  expect(browserLaunchOptions("chrome")).toEqual({ channel: "chrome" });
  expect(browserLaunchOptions("msedge")).toEqual({ channel: "msedge" });
  expect(browserLaunchOptions("chromium", process.execPath)).toEqual({ executablePath: process.execPath });
});
