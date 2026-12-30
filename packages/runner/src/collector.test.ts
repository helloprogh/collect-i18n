import { EventEmitter } from "node:events";
import type { Locator, Page } from "playwright-core";
import { describe, expect, it, vi } from "vitest";
import { LOADING_INDICATOR_SELECTORS, LOADING_INDICATOR_SELECTOR_LIST, DEFAULT_DROPDOWN_OPTION_SELECTORS, DEFAULT_DIALOG_SELECTORS, DEFAULT_SWEEP_SELECTORS, DEFAULT_TOAST_HOST_SELECTORS, BrowserCollector, CollectorError, captureMarkerSpec, clickResolvedLocator, collectorErrorCode, computeTargetBlocked, cropClipForTarget, isBrowserGoneError, isLoadingElement, loadingSamplePoints, markerTolerantRegExp, mergedDialogSelectors, mergedDropdownOptionSelectors, mergedLoadingSelectors, mergedToastHostSelectors, resolveProjectUrl, resolveSweepSelectors, sameRouteUrl, stripInlineMarkers } from "./collector.js";

describe("isBrowserGoneError", () => {
  it("detects crashed-browser Playwright errors", () => {
    expect(isBrowserGoneError(new Error("browser has been closed"))).toBe(true);
    expect(isBrowserGoneError(new Error("Target page, context or browser has been closed"))).toBe(true);
    expect(isBrowserGoneError(new Error("Browser has been closed"))).toBe(true);
  });

  it("matches the wider set of Playwright gone/crash messages case-insensitively", () => {
    const gone = [
      "browser has closed",
      "Browser process has been closed",
      "browser process has died",
      "page crashed",
      "Browser context has been disposed",
      "browser context closed.",
      "context was destroyed",
      "this page was closed",
      "target closed",
      "Target closed",
      "connection closed",
      "browser disconnected",
      "the websocket connection was closed",
      "Protocol error (Target.setDiscoverTargets): browser is no longer reachable",
      "Error: Browser closed.",
    ];
    for (const message of gone) {
      expect(isBrowserGoneError(new Error(message))).toBe(true);
    }
  });

  it("ignores unrelated errors", () => {
    expect(isBrowserGoneError(new Error("Timed out waiting for i18n key: dashboard.title"))).toBe(false);
    expect(isBrowserGoneError(new Error("Select options must be strings"))).toBe(false);
    expect(isBrowserGoneError(undefined)).toBe(false);
    expect(isBrowserGoneError("browser has been closed")).toBe(false);
  });
});

describe("captureMarkerSpec", () => {
  it("creates a text-free marker around the rendered target", () => {
    const marker = captureMarkerSpec(
      { x: 100, y: 60, width: 120, height: 24 },
      "capture-marker",
    );

    expect(marker).toEqual({
      id: "capture-marker",
      style: expect.stringContaining("left:96px;top:56px;width:128px;height:32px"),
    });
    expect(marker.style).toContain("border:4px solid #ef4444");
    expect(Object.keys(marker)).toEqual(["id", "style"]);
    expect(JSON.stringify(marker)).not.toContain("keyPath");
  });
});

describe("resolveProjectUrl", () => {
  const baseUrl = "http://127.0.0.1:5173/";

  it("resolves a plain router path against the dev server root", () => {
    expect(resolveProjectUrl("/users", { baseUrl })).toBe("http://127.0.0.1:5173/users");
  });

  it("prefixes the resolved Vite base", () => {
    expect(resolveProjectUrl("/users", { baseUrl, viteBase: "/admin/" })).toBe(
      "http://127.0.0.1:5173/admin/users",
    );
    expect(resolveProjectUrl("/", { baseUrl, viteBase: "/admin/" })).toBe(
      "http://127.0.0.1:5173/admin/",
    );
  });

  it("keeps hash-history routes behind a fragment", () => {
    expect(resolveProjectUrl("/users", { baseUrl, hashRouter: true })).toBe(
      "http://127.0.0.1:5173/#/users",
    );
    expect(resolveProjectUrl("/users", { baseUrl, viteBase: "/admin/", hashRouter: true })).toBe(
      "http://127.0.0.1:5173/admin/#/users",
    );
    for (const path of ["#/users", "/#/users"]) {
      expect(resolveProjectUrl(path, { baseUrl, viteBase: "/admin/", hashRouter: true })).toBe(
        "http://127.0.0.1:5173/admin/#/users",
      );
    }
  });

  it("accepts absolute same-origin URLs such as the current page on reload", () => {
    const current = "http://127.0.0.1:5173/admin/#/users";
    expect(resolveProjectUrl(current, { baseUrl, viteBase: "/admin/", hashRouter: true })).toBe(current);
  });

  it("uses only the pathname of an absolute URL base such as a CDN", () => {
    expect(resolveProjectUrl("/users", { baseUrl, viteBase: "https://cdn.example.com/foo/" })).toBe(
      "http://127.0.0.1:5173/foo/users",
    );
    expect(resolveProjectUrl("/users", { baseUrl, viteBase: "https://cdn.example.com/" })).toBe(
      "http://127.0.0.1:5173/users",
    );
  });

  it("keeps hash-history routes behind a fragment with an absolute URL base", () => {
    expect(resolveProjectUrl("/users", { baseUrl, viteBase: "https://cdn.example.com/foo/", hashRouter: true })).toBe(
      "http://127.0.0.1:5173/foo/#/users",
    );
  });

  it("rejects cross-origin navigation", () => {
    expect(() => resolveProjectUrl("https://evil.example/x", { baseUrl })).toThrow(
      /outside project origin/
    );
  });
});

describe("sameRouteUrl (R5 plan page reuse)", () => {
  const baseUrl = "http://127.0.0.1:5173/";

  it("is true when the active page already shows the plan route", () => {
    expect(sameRouteUrl("http://127.0.0.1:5173/users", "/users", { baseUrl })).toBe(true);
    expect(sameRouteUrl("http://127.0.0.1:5173/admin/#/users", "/users", { baseUrl, viteBase: "/admin/", hashRouter: true })).toBe(true);
    expect(sameRouteUrl("http://127.0.0.1:5173/", "/", { baseUrl })).toBe(true);
  });

  it("is false when the page shows a different route or is blank", () => {
    expect(sameRouteUrl("http://127.0.0.1:5173/", "/users", { baseUrl })).toBe(false);
    expect(sameRouteUrl("http://127.0.0.1:5173/users", "/orders", { baseUrl })).toBe(false);
    expect(sameRouteUrl("about:blank", "/users", { baseUrl })).toBe(false);
    expect(sameRouteUrl("", "/users", { baseUrl })).toBe(false);
  });

  it("is false for a cross-origin current URL or unresolvable plan route", () => {
    expect(sameRouteUrl("https://evil.example/users", "/users", { baseUrl })).toBe(false);
    expect(sameRouteUrl("http://127.0.0.1:5173/users", "https://evil.example/x", { baseUrl })).toBe(false);
  });
});

describe("clickResolvedLocator", () => {
  it("clicks a wrapping label for a covered semantic radio input", async () => {
    const labelClick = vi.fn(async () => undefined);
    const directClick = vi.fn(async () => undefined);
    const directCheck = vi.fn(async () => undefined);
    const locator = {
      first: () => locator,
      getAttribute: vi.fn(async () => "radio"),
      locator: vi.fn(() => ({ count: vi.fn(async () => 1), click: labelClick })),
      click: directClick,
      check: directCheck,
    } as unknown as Locator;

    await clickResolvedLocator(locator, 2_000);

    expect(labelClick).toHaveBeenCalledWith({ timeout: 2_000 });
    expect(directClick).not.toHaveBeenCalled();
    expect(directCheck).not.toHaveBeenCalled();
  });

  it("force-checks a native control when it has no wrapping label", async () => {
    const directCheck = vi.fn(async () => undefined);
    const locator = {
      first: () => locator,
      getAttribute: vi.fn(async () => "checkbox"),
      locator: vi.fn(() => ({ count: vi.fn(async () => 0) })),
      click: vi.fn(async () => undefined),
      check: directCheck,
    } as unknown as Locator;

    await clickResolvedLocator(locator, 3_000);

    expect(directCheck).toHaveBeenCalledWith({ timeout: 3_000, force: true });
  });
});

describe("Key-only visible target selection", () => {
  it("requires the requested live key, marker kind, positive visibility and an intersecting rect", async () => {
    const rect = { x: 20, y: 30, width: 80, height: 24 };
    const valid = { key: "wanted", kind: "marker", visible: true, text: "相同文本", rect };
    const rescan = vi.fn();
    const collector = new BrowserCollector({ baseUrl: "http://localhost:5173", artifactDir: ".", userDataDir: "." });
    const page = {
      url: () => "http://localhost:5173/",
      evaluate: async (callback: (value: unknown) => unknown, value: unknown) => callback(value),
    } as unknown as Page;
    Object.assign(collector, { page });
    vi.stubGlobal("innerWidth", 1000);
    vi.stubGlobal("innerHeight", 700);
    vi.stubGlobal("document", {});
    vi.stubGlobal("location", { href: "http://localhost:5173/" });
    const targets = vi.fn(() => [valid]);
    const focus = vi.fn();
    vi.stubGlobal("window", { __COLLECT_I18N__: { targets, rescan, focus } });
    try {
      expect(await collector.captureVisibleTargets(["wanted", "wanted"])).toEqual([
        { key: "wanted", binding: "marker", text: "相同文本", route: "http://localhost:5173/", rect },
      ]);
      expect(rescan).toHaveBeenCalled();
      expect(await collector.waitForKey("wanted", 500)).toMatchObject({ key: "wanted", rect });
      expect(focus).not.toHaveBeenCalled();
      const offscreen = [{ ...valid, rect: { ...rect, y: 800 } }];
      targets.mockReturnValueOnce(offscreen).mockReturnValueOnce(offscreen);
      expect(await collector.waitForKey("wanted", 500)).toMatchObject({ key: "wanted", rect });
      expect(focus).toHaveBeenCalledOnce();
      const invalid = [
        { ...valid, key: "other" }, { ...valid, kind: "legacy" },
        { ...valid, visible: false }, { ...valid, visible: undefined },
        { ...valid, rect: undefined }, { ...valid, rect: { ...rect, width: 0 } },
        { ...valid, rect: { ...rect, x: 1000 } }, { ...valid, rect: { ...rect, y: -24 } },
      ];
      for (const candidate of invalid) {
        targets.mockReturnValue([candidate] as typeof valid[]);
        expect(await collector.captureVisibleTargets(["wanted"])).toEqual([]);
      }
    } finally { vi.unstubAllGlobals(); }
  });

  it("strips current protocol boundaries from action names, not just old inline tokens", () => {
    const marked = "打开\u2064\u2060\u2063\u2062\u2061\u2064";
    expect(stripInlineMarkers(marked)).toBe("打开");
    expect(markerTolerantRegExp("打开").test(marked)).toBe(true);
  });
});

describe("runtime marker tolerance", () => {
  it("strips invisible provenance markers from translated text", () => {
    expect(stripInlineMarkers("新建\u2063\u2060\u2061\u2063")).toBe("新建");
    expect(stripInlineMarkers("打开抽屉\u2063\u2061\u2062\u2063\u2063")).toBe("打开抽屉");
    expect(stripInlineMarkers("plain text")).toBe("plain text");
  });

  it("builds a full-match pattern that tolerates markers and whitespace", () => {
    expect(markerTolerantRegExp("新建").test("新建\u2063\u2060\u2061\u2063")).toBe(true);
    expect(markerTolerantRegExp("打开抽屉").test("打开抽屉\u2063\u2061\u2062\u2063")).toBe(true);
    expect(markerTolerantRegExp("Save").test("Save\u2063\u2060\u2063")).toBe(true);
    expect(markerTolerantRegExp("打开抽屉").test("打开\u2063\u2060\u2063抽屉")).toBe(true);
    expect(markerTolerantRegExp("打开抽屉").test("打开别的抽屉")).toBe(false);
  });
});

describe("clickResolvedLocator generic path", () => {
  it("waits for visibility before clicking a plain control", async () => {
    const waitFor = vi.fn(async () => undefined);
    const directClick = vi.fn(async () => undefined);
    const locator = {
      first: () => locator,
      getAttribute: vi.fn(async () => null),
      locator: vi.fn(),
      waitFor,
      click: directClick,
      check: vi.fn(),
    } as unknown as Locator;

    await clickResolvedLocator(locator, 1_000);

    expect(waitFor).toHaveBeenCalledWith({ state: "visible", timeout: 1_000 });
    expect(directClick).toHaveBeenCalledWith({ timeout: 1_000 });
  });

  it("force-clicks as a fallback when actionability keeps timing out", async () => {
    const waitFor = vi.fn(async () => undefined);
    const directClick = vi.fn()
      .mockRejectedValueOnce(new Error("locator.click: Timeout"))
      .mockResolvedValueOnce(undefined);
    const locator = {
      first: () => locator,
      getAttribute: vi.fn(async () => null),
      locator: vi.fn(),
      waitFor,
      click: directClick,
      check: vi.fn(),
    } as unknown as Locator;

    await clickResolvedLocator(locator, 2_000);

    expect(directClick).toHaveBeenNthCalledWith(1, { timeout: 2_000 });
    expect(directClick).toHaveBeenNthCalledWith(2, { timeout: 2_000, force: true });
  });
});


describe("loading indicator detection", () => {
  it("recognizes Element Plus, Ant Design, Naive UI, Arco and NProgress loading overlays", () => {
    expect(isLoadingElement({ classList: { contains: (name: string) => name === "el-loading-mask" } })).toBe(true);
    expect(isLoadingElement({ classList: { contains: (name: string) => name === "el-loading-spinner" } })).toBe(true);
    expect(isLoadingElement({ classList: { contains: (name: string) => name === "el-skeleton" } })).toBe(true);
    expect(isLoadingElement({ classList: { contains: (name: string) => name === "ant-spin-spinning" } })).toBe(true);
    expect(isLoadingElement({ classList: { contains: (name: string) => name === "n-spin-body" } })).toBe(true);
    expect(isLoadingElement({ classList: { contains: (name: string) => name === "arco-spin-mask" } })).toBe(true);
    expect(isLoadingElement({ classList: { contains: (name: string) => name === "arco-spin-loading" } })).toBe(true);
    expect(isLoadingElement({ id: "nprogress" })).toBe(true);
    expect(isLoadingElement({
      classList: { contains: (name: string) => name === "el-icon" || name === "is-loading" },
    })).toBe(true);
  });

  it("honors the opt-in data-collect-i18n-loading hook", () => {
    expect(isLoadingElement({ dataset: { collectI18nLoading: "" } })).toBe(true);
  });

  it("ignores ordinary elements and null", () => {
    expect(isLoadingElement(null)).toBe(false);
    expect(isLoadingElement({ classList: { contains: () => false }, dataset: {} })).toBe(false);
    expect(isLoadingElement({ classList: { contains: (name: string) => name === "el-loading-mask" } })).toBe(true);
  });

  it("exposes the shared selector list used by the collector", () => {
    expect(LOADING_INDICATOR_SELECTORS).toContain(".el-loading-mask");
    expect(LOADING_INDICATOR_SELECTORS).toContain(".el-skeleton");
    expect(LOADING_INDICATOR_SELECTORS).toContain(".n-spin-body");
    expect(LOADING_INDICATOR_SELECTORS).toContain(".arco-spin-mask");
    expect(LOADING_INDICATOR_SELECTORS).toContain("#nprogress");
    expect(LOADING_INDICATOR_SELECTORS).toContain("[data-collect-i18n-loading]");
  });
});
describe("F1: configurable loading selectors", () => {
  it("keeps the built-in list as the default", () => {
    expect(mergedLoadingSelectors()).toEqual(LOADING_INDICATOR_SELECTOR_LIST);
  });

  it("appends project selectors without losing built-ins", () => {
    expect(mergedLoadingSelectors([".custom-spinner", " .table-loading "])).toEqual([
      ...LOADING_INDICATOR_SELECTOR_LIST,
      ".custom-spinner",
      ".table-loading",
    ]);
    expect(mergedLoadingSelectors([""])).toEqual(LOADING_INDICATOR_SELECTOR_LIST);
  });
});

describe("browser.controls interaction selectors", () => {
  it("appends project dropdown/dialog/toast selectors without losing built-ins", () => {
    expect(mergedDropdownOptionSelectors()).toEqual(DEFAULT_DROPDOWN_OPTION_SELECTORS);
    expect(mergedDialogSelectors()).toEqual(DEFAULT_DIALOG_SELECTORS);
    expect(mergedToastHostSelectors()).toEqual(DEFAULT_TOAST_HOST_SELECTORS);

    expect(mergedDropdownOptionSelectors([" .my-select-menu__item ", ""]))
      .toEqual([...DEFAULT_DROPDOWN_OPTION_SELECTORS, ".my-select-menu__item"]);
    expect(mergedDialogSelectors([".v-dialog"]))
      .toEqual([...DEFAULT_DIALOG_SELECTORS, ".v-dialog"]);
    expect(mergedToastHostSelectors([".q-toast"]))
      .toEqual([...DEFAULT_TOAST_HOST_SELECTORS, ".q-toast"]);
  });

  it("keeps ARIA option roles and non-Element-Plus fallbacks in the built-in defaults", () => {
    expect(DEFAULT_DROPDOWN_OPTION_SELECTORS.some((selector) => selector.includes('[role="option"]'))).toBe(true);
    expect(DEFAULT_DROPDOWN_OPTION_SELECTORS.some((selector) => selector.includes(".ant-select-item-option"))).toBe(true);
    expect(DEFAULT_DIALOG_SELECTORS.some((selector) => selector.includes('[role="dialog"]'))).toBe(true);
    expect(DEFAULT_TOAST_HOST_SELECTORS.some((selector) => selector.includes(".ant-message"))).toBe(true);
  });
});

describe("F3: multi-point sampling geometry", () => {
  const viewport = { width: 1440, height: 900 };

  it("samples the center plus the four corner pixels of the target", () => {
    const points = loadingSamplePoints({ x: 100, y: 50, width: 200, height: 100 }, viewport);
    expect(points).toHaveLength(5);
    expect(points[0]).toEqual({ x: 200, y: 100 });
    const corners = points.slice(1).sort((a, b) => a.x - b.x || a.y - b.y);
    expect(corners).toEqual([
      { x: 100, y: 50 },
      { x: 100, y: 149 },
      { x: 299, y: 50 },
      { x: 299, y: 149 },
    ]);
  });

  it("clamps viewport-edge rectangles and falls back to the center", () => {
    const points = loadingSamplePoints({ x: -20, y: -10, width: 10, height: 10 }, viewport);
    expect(points.length).toBeGreaterThan(0);
    for (const point of points) {
      expect(point.x).toBeGreaterThanOrEqual(0);
      expect(point.y).toBeGreaterThanOrEqual(0);
    }
    expect(loadingSamplePoints({ x: 0, y: 0, width: 1, height: 1 }, viewport)).toEqual([{ x: 0, y: 0 }]);
  });
});

describe("F3: target blocked any-hit rule", () => {
  it("blocks as soon as a single sampled point is covered", () => {
    expect(computeTargetBlocked(0, 5)).toBe(false);
    expect(computeTargetBlocked(1, 5)).toBe(true);
    expect(computeTargetBlocked(3, 5)).toBe(true);
  });

  it("never blocks an unsampled target", () => {
    expect(computeTargetBlocked(1, 0)).toBe(false);
  });
});

describe("F2: crop fallback geometry", () => {
  const viewport = { width: 1440, height: 900 };

  it("inflates the target rect by the 48px default margin", () => {
    expect(cropClipForTarget({ x: 100, y: 50, width: 200, height: 100 }, viewport)).toEqual({
      x: 52,
      y: 2,
      width: 296,
      height: 196,
    });
    expect(cropClipForTarget({ x: 100, y: 50, width: 200, height: 100 }, viewport, 0)).toEqual({
      x: 100,
      y: 50,
      width: 200,
      height: 100,
    });
  });

  it("clamps to the viewport and keeps a minimum size", () => {
    const clip = cropClipForTarget({ x: 1400, y: 850, width: 200, height: 100 }, viewport);
    expect(clip.x + clip.width).toBeLessThanOrEqual(1440);
    expect(clip.y + clip.height).toBeLessThanOrEqual(900);
    expect(clip.width).toBeGreaterThanOrEqual(1);
    expect(clip.height).toBeGreaterThanOrEqual(1);
  });
});

describe("F5: structured collector errors", () => {
  it("carries a machine-readable code and details", () => {
    const error = new CollectorError(
      "loading_overlay_timeout",
      "Loading overlay still covers target dashboard.title; skipping to avoid a spinner screenshot",
      { key: "dashboard.title" },
    );
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe("CollectorError");
    expect(error.code).toBe("loading_overlay_timeout");
    expect(error.details).toEqual({ key: "dashboard.title" });
    expect(error.message).toContain("Loading overlay still covers target");
  });

  it("classifies only CollectorError instances", () => {
    expect(collectorErrorCode(new CollectorError("key_not_found", "Timed out waiting for i18n key: x", { key: "x" })))
      .toBe("key_not_found");
    expect(collectorErrorCode(new Error("Timed out waiting for i18n key: x"))).toBeUndefined();
    expect(collectorErrorCode("loading_overlay_timeout")).toBeUndefined();
  });

  it("keeps origin-navigation failures code-tagged without breaking the message contract", () => {
    try {
      resolveProjectUrl("https://evil.example/x", { baseUrl: "http://127.0.0.1:5173/" });
      expect.unreachable("cross-origin navigation should throw");
    } catch (error) {
      expect((error as Error).message).toMatch(/outside project origin/);
      expect(collectorErrorCode(error)).toBe("navigation_out_of_origin");
    }
  });
});
describe("resolveSweepSelectors", () => {
  it("returns the Element Plus defaults when no config is given", () => {
    expect(resolveSweepSelectors()).toEqual(DEFAULT_SWEEP_SELECTORS);
    expect(resolveSweepSelectors({})).toEqual(DEFAULT_SWEEP_SELECTORS);
  });

  it("sweeps collapsed Element Plus submenus so sidebar entries mount", () => {
    expect(DEFAULT_SWEEP_SELECTORS.deepWidget).toContain(".el-sub-menu__title");
  });

  it("keeps the engine component-library-agnostic: any selector overrides win", () => {
    const resolved = resolveSweepSelectors({
      treeExpand: ".mat-tree-node__expand:not(.is-leaf)",
      paginationNext: ".mat-paginator button.next",
      deepWidget: ".mat-form-field,.mat-datepicker-toggle",
      closePopper: ".mat-select-panel,.mat-menu-panel",
    });
    expect(resolved.treeExpand).toBe(".mat-tree-node__expand:not(.is-leaf)");
    expect(resolved.paginationNext).toBe(".mat-paginator button.next");
    expect(resolved.deepWidget).toBe(".mat-form-field,.mat-datepicker-toggle");
    expect(resolved.closePopper).toBe(".mat-select-panel,.mat-menu-panel");
  });

  it("merges partial overrides over the untouched defaults", () => {
    const resolved = resolveSweepSelectors({ paginationNext: ".ant-pagination-next" });
    expect(resolved.paginationNext).toBe(".ant-pagination-next");
    expect(resolved.treeExpand).toBe(DEFAULT_SWEEP_SELECTORS.treeExpand);
    expect(resolved.deepWidget).toBe(DEFAULT_SWEEP_SELECTORS.deepWidget);
    expect(resolved.closePopper).toBe(DEFAULT_SWEEP_SELECTORS.closePopper);
  });

  it("never mutates the shared defaults", () => {
    const before = { ...DEFAULT_SWEEP_SELECTORS };
    resolveSweepSelectors({ treeExpand: ".x", paginationNext: ".y" });
    expect(DEFAULT_SWEEP_SELECTORS).toEqual(before);
  });
});



describe("collector page selection", () => {
  it("recognizes a blank or closed page and keeps a manually opened dialog on its current route", () => {
    const collector = new BrowserCollector({ baseUrl: "http://localhost", artifactDir: ".", userDataDir: "." });
    expect(collector.isBlank()).toBe(true);
    const page = { url: () => "about:blank", isClosed: () => false };
    Object.assign(collector, { page });
    expect(collector.isBlank()).toBe(true);
    page.url = () => "http://localhost/#/dialog";
    expect(collector.isBlank()).toBe(false);
    page.isClosed = () => true;
    expect(collector.isBlank()).toBe(true);
  });

  it("does not open a plan route twice when the first step explicitly navigates to it", async () => {
    const collector = new BrowserCollector({ baseUrl: "http://localhost", artifactDir: ".", userDataDir: "." });
    Object.assign(collector, { page: { url: () => "about:blank", isClosed: () => false } });
    const open = vi.spyOn(collector, "open").mockResolvedValue(undefined);
    vi.spyOn(collector, "waitForKey").mockRejectedValue(new Error("key not mounted"));
    await expect(collector.executePlan({
      version: 1, targetKey: "dialog.save", route: "/users",
      steps: [{ type: "goto", path: "/users" }],
    })).rejects.toThrow("key not mounted");
    expect(open).toHaveBeenCalledTimes(1);
  });
});

describe("collector setup diagnostics", () => {
  const collector = new BrowserCollector({ baseUrl: "http://localhost", artifactDir: ".", userDataDir: "." });

  function fakePage(setup?: string, error?: string) {
    return Object.assign(new EventEmitter(), {
      goto: vi.fn(),
      evaluate: vi.fn().mockResolvedValue({ setup, error, ready: false }),
      url: () => "http://localhost/?session=private#/route?code=private",
    });
  }

  it.each([["missing-export", "i18n.exportName"], ["attach-failed", "postTranslation"], ["factory-failed", "createI18n"]])(
    "reports %s with the bootstrap cause without waiting for navigation timeout", async (state, hint) => {
      const page = fakePage(state, "Vue I18n startup failed: invalid options");
      page.goto.mockImplementation(() => page.emit("pageerror", new Error("secondary error")));
      await expect(collector.open("/", page as unknown as Page)).rejects.toMatchObject({
        code: "collector_not_ready", message: expect.stringContaining(hint),
        details: { setup: state, browserError: "Vue I18n startup failed: invalid options" },
      });
      expect(page.evaluate).toHaveBeenCalledTimes(1);
      expect(page.eventNames()).toEqual([]);
    },
  );

  it.each(["pageerror", "console"])("reports early %s failures, redacts secrets and detaches listeners", async event => {
    const page = fakePage();
    const expected = 'Expected export "i18n" with a global Composer from src/lang.js';
    const message = expected + '?code=private Authorization: Bearer private\n  at app (private)';
    page.goto.mockImplementation(() => {
      page.emit("console", { type: () => "log", text: () => "private" });
      if (event === "pageerror") page.emit(event, new Error(message));
      else page.emit(event, { type: () => "error", text: () => message });
    });
    const error = await collector.open("/", page as unknown as Page).catch(failure => failure);
    expect(error).toMatchObject({
      code: "collector_not_ready", message: expect.stringContaining(expected),
      details: { url: "http://localhost/", browserError: expect.stringContaining(expected) },
    });
    expect(error.message).not.toContain("private");
    expect(JSON.stringify(error.details)).not.toContain("private");
    expect(page.eventNames()).toEqual([]);
    expect(page.evaluate).toHaveBeenCalledTimes(1);
  });

  it("clears navigation errors even when goto rejects", async () => {
    const page = fakePage();
    page.goto.mockRejectedValue(new Error("network failed"));
    await expect(collector.open("/", page as unknown as Page)).rejects.toThrow("network failed");
    expect(page.eventNames()).toEqual([]);
  });
});
