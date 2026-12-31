import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { BrowserContext, ConsoleMessage, Locator, Page, Route } from "playwright-core";
import { isClipboardStep, PlanClipboard } from "./clipboard.js";
import { browserLaunchOptions, playwrightModule } from "./browser.js";
import { bounded } from "./timeout.js";
import { extendNextTimer } from "./timer.js";
import { nextInteraction, type SweepOptions } from "./sweep.js";
import { moveHeldMouse, performGesture } from "./gestures.js";
import { attachAxiosMocks } from "./axios-mocks.js";
import { PlanScenario, relatedKeys, type MockRequest } from "./plan-scenario.js";
import { chineseRoute, localeIssue, type LocaleProbe } from "./locale.js";
import { parseTriggerPlan, planSettings, mockRulesSchema, type MockHit, type MockRule, type ParsedTriggerPlan, type PlanLocator, type TriggerPlan } from "./plan.js";

export interface BrowserCollectorOptions {
  sweep?: SweepOptions;
  baseUrl: string;
  /** Resolved Vite `base` from the project dev server (for example `/admin/`). */
  viteBase?: string;
  /** True when the app uses vue-router hash history (createWebHashHistory). */
  hashRouter?: boolean;
  artifactDir: string;
  userDataDir: string;
  /** @deprecated Accepted for compatibility. Capture always runs headlessly. */
  headless?: boolean;
  channel?: "chrome" | "msedge" | "chromium";
  defaultTimeoutMs?: number;
  viewport?: { width: number; height: number };
  locale?: string;
  /** Present when the application should render the zh-cn source catalog. */
  sourceTexts?: ReadonlyMap<string, string>;
  localeStorage?: Array<{ area: "localStorage" | "sessionStorage"; name: string; value: string }>;
  cookies?: Array<{ name: string; value: string }>;
  /**
   * The application’s own language preference is applied before navigation.
   * Rendered text is checked independently at capture time.
   */
  localeCookie?: { name: string; value: string };
  planTimeoutMs?: number;
  /**
   * Additional CSS selectors that identify loading/skeleton overlays from the
   * project's own component libraries (naive-ui, Arco, NProgress, custom
   * skeleton screens, ...). They are appended to the built-in Element Plus /
   * Ant Design / opt-in list so existing detection can never regress; pass []
   * to keep only the built-ins.
   */
  extraLoadingSelectors?: string[];
  /** @deprecated Ignored. Evidence always shows the entire viewport. */
  loadingCropMarginPx?: number;
  /** Bounded window (ms) to wait for a covering overlay to clear before a
   * capture is skipped with loading_overlay_timeout. Default 5_000 (matches
   * the pre-F2 hard-coded settle wait so default behavior is unchanged). */
  loadingClearWaitMs?: number;
  /**
   * Extra dropdown-option selectors (browser.controls.dropdownOptionSelector,
   * comma-split) appended to the built-in list so custom select widgets can
   * be driven deterministically.
   */
  extraDropdownOptionSelectors?: string[];
  /** Extra dialog selectors (browser.controls.dialogSelector) appended to the
   * built-in ambiguity-resolution dialog list. */
  extraDialogSelectors?: string[];
  /** @deprecated Ignored. Key-only capture never discovers evidence by toast text/hosts. */
  extraToastHostSelectors?: string[];
}

export interface RuntimeTargetSnapshot {
  key: string;
  binding?: string;
  attribute?: string;
  text: string;
  route: string;
  rect: { x: number; y: number; width: number; height: number };
}

/** Document-local identity is used only while verifying a live frame. */
type LiveTarget = RuntimeTargetSnapshot & { markerId?: string };

export interface CollectedEvidence extends RuntimeTargetSnapshot {
  screenshotPath: string;
  screenshotSha256: string;
  capturedAt: string;
  source: "deterministic" | "agent" | "manual";
  plan?: ParsedTriggerPlan;
  mockHits?: MockHit[];
  stageId?: string;
}

interface VerifiedFrame {
  evidence: CollectedEvidence;
  screenshot: Buffer;
}

/**
 * Build a same-origin dev-server URL for a router path. Router paths are plain
 * paths (`/users`), so they must be prefixed with the resolved Vite `base` and,
 * for hash-history routers, placed behind a `#` fragment. Absolute URLs are
 * returned unchanged after an origin check (used when reloading the current
 * page, whose `location.href` already contains the base and hash).
 */
export function resolveProjectUrl(
  path: string,
  options: Pick<BrowserCollectorOptions, "baseUrl" | "viteBase" | "hashRouter">,
): string {
  const base = new URL(options.baseUrl);
  const absolute = /^[a-zA-Z][a-zA-Z\d+.-]*:/.test(path) || path.startsWith("//");
  const target = absolute
    ? new URL(path)
    : buildProjectUrl(base.origin, path, options.viteBase ?? "/", options.hashRouter === true);
  if (target.origin !== base.origin) {
    throw new CollectorError(
      "navigation_out_of_origin",
      `TriggerPlan cannot navigate outside project origin: ${target.origin}`,
      { target: target.toString() },
    );
  }
  return target.toString();
}

/**
 * True when the active page already shows the route a TriggerPlan would open,
 * so executePlan can skip the redundant full navigation (Vite rebuild + route
 * settle, several seconds per plan) and reuse the current page. Same-origin
 * URLs are compared exactly; blank pages or anything that fails to resolve
 * behave as "not the same" so navigation still happens.
 */
export function sameRouteUrl(
  currentUrl: string,
  planRoute: string,
  options: Pick<BrowserCollectorOptions, "baseUrl" | "viteBase" | "hashRouter">,
): boolean {
  try {
    if (!currentUrl || currentUrl === "about:blank") return false;
    return new URL(resolveProjectUrl(planRoute, options)).href === new URL(currentUrl).href;
  } catch {
    return false;
  }
}

function basePathFromViteBase(viteBase: string): string {
  // Vite allows base to be a full URL (for example a CDN origin). Only its
  // pathname is meaningful for a same-origin dev-server navigation; the
  // collector origin is fixed by the project's own app base URL.
  if (/^[a-zA-Z][a-zA-Z\d+.-]*:/.test(viteBase) || viteBase.startsWith("//")) {
    try {
      const parsed = new URL(viteBase);
      return parsed.pathname === "/" ? "" : parsed.pathname.replace(/\/+$/, "");
    } catch {
      // Fall through to the relative-path interpretation.
    }
  }
  const normalizedBase = viteBase.startsWith("/") ? viteBase : `/${viteBase}`;
  return normalizedBase === "/" ? "" : normalizedBase.replace(/\/+$/, "");
}

function buildProjectUrl(
  origin: string,
  path: string,
  viteBase: string,
  hashRouter: boolean,
): URL {
  const basePath = basePathFromViteBase(viteBase);
  // Manual and Agent plans may include the hash-history prefix already.
  const route = hashRouter ? path.replace(/^\/?#(?=\/|$)/, "") : path;
  const routePath = route.startsWith("/") ? route : `/${route}`;
  const url = hashRouter
    ? `${origin}${basePath}/#${routePath}`
    : `${origin}${basePath}${routePath}`;
  return new URL(url);
}

export interface RuntimeInspection {
  url: string;
  collectorInstalled: boolean;
  locales?: LocaleProbe["locales"];
  markedElements: number;
  pendingDescriptors: number;
  snapshots: Array<{
    key?: string;
    kind?: string;
    connected?: boolean;
    visible?: boolean;
    anchorType?: string;
    text?: string;
    rect?: { x: number; y: number; width: number; height: number };
  }>;
}

export interface CaptureMarkerSpec {
  id: string;
  style: string;
}

export function captureMarkerSpec(
  rect: { x: number; y: number; width: number; height: number },
  id = `collect-i18n-marker-${Date.now()}`,
): CaptureMarkerSpec {
  return {
    id,
    style: `position:fixed;z-index:2147483647;pointer-events:none;left:${rect.x - 4}px;top:${rect.y - 4}px;width:${rect.width + 8}px;height:${rect.height + 8}px;border:4px solid #ef4444;border-radius:6px;box-sizing:border-box;box-shadow:0 0 0 9999px rgba(15,23,42,.12)`,
  };
}

interface RuntimeMarkerTarget {
  key: string;
  kind: "marker";
  markerId?: string;
  attribute?: string;
  text: string;
  visible: boolean;
  rect?: RuntimeTargetSnapshot["rect"];
}

type RuntimeWindow = Window & {
  __COLLECT_I18N_ZH_CN__?: boolean;
  __COLLECT_I18N_KEYS__?: {
    locales?: (selectChinese?: boolean) => LocaleProbe["locales"];
    registry?: { sampleViewport?: () => LocaleProbe["samples"] };
  };
  __COLLECT_I18N_SETUP__?: "factory-loaded" | "factory-failed" | "missing-export" | "attach-failed";
  __COLLECT_I18N_SETUP_ERROR__?: string;
  __COLLECT_I18N__?: {
    targets?: (key?: string, track?: boolean) => RuntimeMarkerTarget[];
    containsTextTarget?: (root: Element, key: string, rect: RuntimeTargetSnapshot["rect"]) => boolean;
    getSnapshot?: () => Array<{
      key?: string;
      kind?: string;
      attribute?: string;
      text?: string;
      visible?: boolean;
      rect?: { x: number; y: number; width: number; height: number };
    }>;
    focus?: (target: string) => {
      key?: string;
      kind?: string;
      text?: string;
      visible?: boolean;
      rect?: { x: number; y: number; width: number; height: number };
    } | undefined;
    waitForKey?: (key: string, timeoutMs?: number) => Promise<RuntimeMarkerTarget>;
    setTarget?: (target: { key: string } | null) => void;
    rescan?: (root?: ParentNode) => void;
    waitForTarget?: (
      target: { key: string },
      options?: { timeoutMs?: number; requireVisible?: boolean },
    ) => Promise<{
      key?: string;
      kind?: string;
      text?: string;
      visible?: boolean;
      rect?: { x: number; y: number; width: number; height: number };
    }>;
  };
};

/**
 * Runtime-invisible provenance markers (U+2060-U+2064) appended after
 * translated text pollute accessible names and exact text matches.
 */
const RUNTIME_MARKER_CHAR_RANGE = "\u2060-\u2064";
const RUNTIME_MARKER_PATTERN = /\u2064[\u2060-\u2063]+\u2064/gu;
const LEGACY_MARKER_PATTERN = /\u2063[\u2060-\u2062]+\u2063/gu;
const RUNTIME_MARKER_CHARS = /[\u2060-\u2064]/gu;

export function stripInlineMarkers(value: string): string {
  return value
    .replace(RUNTIME_MARKER_PATTERN, "")
    .replace(LEGACY_MARKER_PATTERN, "")
    .replace(RUNTIME_MARKER_CHARS, "");
}

/**
 * Full-match regular expression that tolerates invisible runtime markers
 * and whitespace between every character, matching how the runtime appends
 * provenance tokens to rendered text (e.g. "新建" vs "新建\u2063\u2060\u2061\u2063").
 */
export function markerTolerantRegExp(value: string): RegExp {
  const clean = stripInlineMarkers(value).trim();
  const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const gap = `[\\s${RUNTIME_MARKER_CHAR_RANGE}]*`;
  return new RegExp(`^${escaped.split("").join(gap)}${gap}$`, "i");
}

/**
 * Built-in DOM selectors that identify visible loading/skeleton overlays from
 * common Vue component libraries. A matching element only counts as "loading"
 * when it is actually painted (has client rects); apps can also opt in with
 * the data-collect-i18n-loading attribute.
 */
export const LOADING_INDICATOR_SELECTOR_LIST = [
  ".el-loading-mask",
  ".el-loading-spinner",
  ".el-skeleton",
  ".el-skeleton__item",
  ".el-icon.is-loading",
  ".ant-spin-spinning",
  // naive-ui mounts .n-spin-body only while its Spin is loading.
  ".n-spin-body",
  // Arco Design renders the mask and the loading label only while loading.
  ".arco-spin-mask",
  ".arco-spin-loading",
  // NProgress mounts #nprogress only while a top progress bar is active.
  "#nprogress",
  "[data-collect-i18n-loading]",
];

/** Backwards-compatible joined selector string used by tests and callers. */
export const LOADING_INDICATOR_SELECTORS = LOADING_INDICATOR_SELECTOR_LIST.join(",");

/**
 * DOM structure hints for the deterministic widget sweep (R7). Project
 * configuration may override any of them so the sweep stays agnostic of the
 * surrounding component library; disable the sweep via config.sweep instead
 * of deleting selectors here.
 */
export interface SweepSelectors {
  treeExpand?: string
  paginationNext?: string
  deepWidget?: string
  closePopper?: string
}

/**
 * Built-in Element Plus structure hints used when config.sweep is absent.
 */
export const DEFAULT_SWEEP_SELECTORS: Required<SweepSelectors> = {
  treeExpand: ".el-tree-node__expand-icon:not(.is-leaf)",
  paginationNext: ".el-pagination .btn-next",
  deepWidget: ".el-cascader,.el-select,.el-select__wrapper,.el-date-editor,.el-sub-menu__title",
  closePopper: ".el-select__popper,.el-cascader__dropdown,.el-picker__popper,.el-popover,.el-tooltip__popper",
};

/** Merge project-supplied sweep selectors over the built-in Element Plus defaults. */
export function resolveSweepSelectors(sweep: SweepSelectors = {}): Required<SweepSelectors> {
  return { ...DEFAULT_SWEEP_SELECTORS, ...sweep };
}

/**
 * Built-in interaction-layer selectors: Element Plus first, then ARIA roles,
 * then the class structures other Vue component libraries render. Project
 * configuration (browser.controls) appends extra selectors to each group so
 * any component library can be supported without touching the engine — the
 * same append-only contract as browser.loadingSelectors.
 */
export const DEFAULT_DROPDOWN_OPTION_SELECTORS = [
  ".el-select-dropdown:visible .el-select-dropdown__item",
  '[role="option"]:visible',
  ".ant-select-item-option:visible",
  ".arco-select-option:visible",
  ".n-base-select-option:visible",
];

export const DEFAULT_DIALOG_SELECTORS = [
  ".el-message-box:visible",
  '[role="dialog"]:visible',
  ".ant-modal:visible",
  ".n-modal:visible",
  ".arco-modal:visible",
];

export const DEFAULT_TOAST_HOST_SELECTORS = [
  ".el-message",
  ".el-message-box",
  ".el-notification",
  '[role="alert"]',
  '[role="dialog"]',
  ".el-popconfirm",
  ".ant-message",
  ".ant-notification",
  ".ant-modal",
  ".arco-message",
  ".arco-notification",
  ".arco-modal",
  ".n-message",
  ".n-message-container",
  ".n-notification",
  ".n-modal",
];

function appendSelectors(builtIn: string[], custom?: string[]): string[] {
  const extra = (custom ?? []).map((selector) => selector.trim()).filter((selector) => selector.length > 0);
  return [...builtIn, ...extra];
}

/** Built-in dropdown-option selectors plus project extras (browser.controls). */
export function mergedDropdownOptionSelectors(custom?: string[]): string[] {
  return appendSelectors(DEFAULT_DROPDOWN_OPTION_SELECTORS, custom);
}

/** Built-in dialog selectors plus project extras (browser.controls). */
export function mergedDialogSelectors(custom?: string[]): string[] {
  return appendSelectors(DEFAULT_DIALOG_SELECTORS, custom);
}

/** Built-in toast/notification host selectors plus project extras (browser.controls). */
export function mergedToastHostSelectors(custom?: string[]): string[] {
  return appendSelectors(DEFAULT_TOAST_HOST_SELECTORS, custom);
}

/**
 * Merge project-supplied loading selectors (F1: configurable selectors) with
 * the built-in list. Custom selectors are appended so built-in detection can
 * never regress while apps can still mark their own spinners.
 */
export function mergedLoadingSelectors(custom?: string[]): string[] {
  return appendSelectors(LOADING_INDICATOR_SELECTOR_LIST, custom);
}

/**
 * Multi-point sampling geometry (F3): the center plus the four corner pixels
 * of the target rectangle (5 points), clamped into the viewport. Points that
 * fall outside the rectangle after clamping are skipped; a degenerate rect
 * falls back to its center point.
 */
export function loadingSamplePoints(
  rect: { x: number; y: number; width: number; height: number },
  viewport: { width: number; height: number },
): Array<{ x: number; y: number }> {
  const candidates = rect.width > 0 && rect.height > 0
    ? [
        { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 },
        { x: rect.x, y: rect.y },
        { x: rect.x + rect.width - 1, y: rect.y },
        { x: rect.x, y: rect.y + rect.height - 1 },
        { x: rect.x + rect.width - 1, y: rect.y + rect.height - 1 },
      ]
    : [{ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }];
  const points: Array<{ x: number; y: number }> = [];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    const x = Math.max(0, Math.min(viewport.width - 1, Math.round(candidate.x)));
    const y = Math.max(0, Math.min(viewport.height - 1, Math.round(candidate.y)));
    if (x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height) {
      const key = x + ":" + y;
      if (!seen.has(key)) {
        seen.add(key);
        points.push({ x, y });
      }
    }
  }
  if (points.length === 0) {
    points.push({
      x: Math.max(0, Math.min(viewport.width - 1, Math.round(rect.x + rect.width / 2))),
      y: Math.max(0, Math.min(viewport.height - 1, Math.round(rect.y + rect.height / 2))),
    });
  }
  return points;
}

/**
 * Any-hit rule for the multi-point loading check (F3): the target counts as
 * blocked as soon as a single sampled point resolves to a loading overlay.
 */
export function computeTargetBlocked(blockedPoints: number, sampledPoints: number): boolean {
  return sampledPoints > 0 && blockedPoints >= 1;
}

/**
 * @deprecated Kept for callers of the geometry helper. The collector no
 * longer crops evidence, even when an unrelated loading indicator is present.
 */
export function cropClipForTarget(
  rect: { x: number; y: number; width: number; height: number },
  viewport: { width: number; height: number },
  marginPx = 48,
): { x: number; y: number; width: number; height: number } {
  const margin = Math.max(0, Math.floor(marginPx));
  const x = Math.max(0, Math.round(rect.x - margin));
  const y = Math.max(0, Math.round(rect.y - margin));
  const width = Math.max(1, Math.min(viewport.width - x, Math.round(rect.width + margin * 2)));
  const height = Math.max(1, Math.min(viewport.height - y, Math.round(rect.height + margin * 2)));
  return { x, y, width, height };
}

/** Machine-readable failure categories (F5) for the collector. */
export type CollectorErrorCode =
  | "navigation_out_of_origin"
  | "collector_not_ready"
  | "locale_mismatch"
  | "key_not_found"
  | "mock_not_matched"
  | "unmocked_write"
  | "timer_not_matched"
  | "plan_step_failed"
  | "target_out_of_viewport"
  | "loading_overlay_timeout"
  | "loading_overlay_persists"
  | "loading_overlay_race"
  | "capture_timeout"
  | "plan_deadline"
  | "target_changed"
  | "login_timeout";

/**
 * Structured collector error. The message stays human-readable (unchanged
 * from previous releases), while code lets callers branch programmatically:
 * a task blocked by a persistent loading overlay can be retried or handed to
 * manual without string-matching the message.
 */
export class CollectorError extends Error {
  readonly code: CollectorErrorCode;
  readonly details: Record<string, unknown>;

  constructor(code: CollectorErrorCode, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = "CollectorError";
    this.code = code;
    this.details = details;
  }
}

export function collectorErrorCode(error: unknown): CollectorErrorCode | undefined {
  return error instanceof CollectorError ? error.code : undefined;
}

type LoadingRect = RuntimeTargetSnapshot["rect"] & { spinner?: boolean };

/**
 * One snapshot of the loading-overlay state around a capture (F2/F3/F4):
 * - frameBlocked: any visible loading overlay is painted anywhere in the
 *   viewport. A stable overlay away from the target does not prevent capture.
 * - targetBlocked: any of the sampled points inside the target rectangle
 *   (center plus the four corners, any-hit rule) resolves to a loading overlay.
 * - overlayRects: visible overlay rectangles clipped to the viewport, used to
 *   detect overlays that appear mid-capture.
 */
export interface FrameLoadingSample {
  frameBlocked: boolean;
  targetBlocked: boolean;
  targetBlockedPoints: number;
  targetSampledPoints: number;
  overlayRects: LoadingRect[];
}

/** A rotating square glyph changes its axis-aligned bounds every frame.
 * Only tolerate that motion for an existing small spinner whose center
 * stays fixed, well outside the target. Masks still use exact rectangles. */
function sameOverlayIn(rect: LoadingRect, previous: LoadingRect[], target: RuntimeTargetSnapshot["rect"]) {
  if (sameRectIn(rect, previous)) return true;
  const separate = (box: LoadingRect) => box.spinner && Math.max(box.width, box.height) <= 64 &&
    (box.x + box.width < target.x - 4 || box.y + box.height < target.y - 4 ||
      box.x > target.x + target.width + 4 || box.y > target.y + target.height + 4);
  return separate(rect) && previous.some(box => separate(box) &&
    Math.abs(rect.x + rect.width / 2 - box.x - box.width / 2) <= 1 &&
    Math.abs(rect.y + rect.height / 2 - box.y - box.height / 2) <= 1);
}

function sameRectIn(
  candidate: { x: number; y: number; width: number; height: number },
  list: Array<{ x: number; y: number; width: number; height: number }>,
): boolean {
  return list.some((other) =>
    Math.abs(candidate.x - other.x) <= 1 &&
    Math.abs(candidate.y - other.y) <= 1 &&
    Math.abs(candidate.width - other.width) <= 1 &&
    Math.abs(candidate.height - other.height) <= 1,
  );
}

/**
 * True when an element (or the topmost element at a point) is a loading
 * indicator. Kept dependency-free so it can run inside page.evaluate.
 */
export function isLoadingElement(
  element: {
    id?: string;
    classList?: { contains(name: string): boolean };
    dataset?: Record<string, string | undefined>;
  } | null | undefined,
): boolean {
  if (!element) return false;
  if (element.id === "nprogress") return true;
  const classes = element.classList;
  if (classes) {
    if (classes.contains("el-loading-mask") || classes.contains("el-loading-spinner")) return true;
    if (classes.contains("el-skeleton") || classes.contains("el-skeleton__item")) return true;
    if (classes.contains("ant-spin-spinning")) return true;
    if (classes.contains("n-spin-body")) return true;
    if (classes.contains("arco-spin-mask") || classes.contains("arco-spin-loading")) return true;
    if (classes.contains("el-icon") && classes.contains("is-loading")) return true;
  }
  return element.dataset?.collectI18nLoading !== undefined;
}

/**
 * Click a resolved control by its semantic wrapper when the accessible role
 * points at a covered native radio/checkbox input. Component libraries often
 * render the visible control as a label around that input; clicking the label
 * preserves normal application events without framework-specific selectors.
 */
export async function clickResolvedLocator(locator: Locator, timeoutMs: number, strict = false): Promise<void> {
  const target = strict ? locator : locator.first();
  const inputType = await target.getAttribute("type", { timeout: Math.min(timeoutMs, 5_000) }).catch(() => null);
  if (inputType === "radio" || inputType === "checkbox") {
    const wrappingLabel = target.locator("xpath=ancestor::label[1]");
    if ((await wrappingLabel.count().catch(() => 0)) > 0) {
      await wrappingLabel.click({ timeout: timeoutMs });
      return;
    }
    await target.check({ timeout: timeoutMs, force: !strict });
    return;
  }
  // Never force or blindly repeat an action during a guarded workflow.
  if (strict) return target.click({ timeout: timeoutMs });
  // Element Plus overlays/Teleports animate in: the confirm button can be
  // briefly "not visible" after the overlay mounts. Wait for visibility, then
  // click; force-click as a last resort for animation edge cases.
  await target.waitFor({ state: "visible", timeout: timeoutMs }).catch(() => undefined);
  try {
    await target.click({ timeout: timeoutMs });
  } catch (error) {
    await target.click({ timeout: Math.min(timeoutMs, 5_000), force: true });
  }
}

function safeFilePart(value: string): string {
  return value.replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 120);
}

/**
 * True when a Playwright operation failed because the browser process or its
 * persistent context died (crash, forced quit, resource exhaustion). These
 * errors are fatal to the current BrowserContext but recoverable by relaunching
 * the persistent profile. The phrase list is curated across Playwright
 * versions: a missed variant turns a healable browser crash into a task
 * failure, so matching is case-insensitive and tolerant of trailing dots.
 */
const BROWSER_GONE_PATTERNS = [
  /browser has been closed/i,
  /browser has closed/i,
  /browser is no longer reachable/i,
  /browser process has been closed/i,
  /browser process has died|page crashed/i,
  /target page, context or browser has been closed/i,
  /browser context has been disposed/i,
  /browser context closed/i,
  /browser was closed/i,
  /browser closed/i,
  /context was destroyed/i,
  /target closed|target crashed/i,
  /page was closed|the page has been closed/i,
  /connection closed/i,
  /browser disconnected/i,
  /the websocket connection was closed/i,
  /protocol error.*(?:connection lost|browser gone|target crashed)/i,
];

export function isBrowserGoneError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const message = String(error.message ?? "").replace(/\.+$/u, "");
  return BROWSER_GONE_PATTERNS.some((pattern) => pattern.test(message));
}

// Only retain a single-line cause while navigating. Never serialize browser
// console arguments, cookies, full URL parameters or stacks into task errors.
function browserDiagnostic(message: string): string {
  return message.split(/[\r\n]/, 1)[0]!
    .replace(/(https?:\/\/)[^/\s]+@/gi, "$1")
    .replace(/[?#][^\s"']+/g, "")
    .replace(/\b(?:Bearer|Basic)\s+\S+/gi, "[redacted]")
    .replace(/\b(?:authorization|(?:set-)?cookie|password|passwd|secret|(?:access|refresh|id)?[_-]?token|api[_-]?key|session(?:id)?)["']?\s*[:=].*/gi, "[redacted]")
    .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, "[redacted]")
    .trim().slice(0, 400);
}

const setupFailurePattern = /Expected export .+ with a global Composer|does not provide an export named ['"]createI18n['"]|Failed to resolve module specifier ['"]vue-i18n['"]/i;

export class BrowserCollector {
  private context?: BrowserContext;
  private page?: Page;
  private scenario = new PlanScenario([]);
  private get rules() { return this.scenario.active; }
  // The first navigation into or out of a simulated scenario must remount
  // the application, even if the only URL difference is the hash.
  private refreshOnNextOpen = false;
  private detectedGone = false;
  private restarting = false;
  /** Resolved loading-overlay selectors (F1): built-ins plus project extras. */
  private readonly loadingSelectorList: string[];
  private readonly loadingSelectors: string;
  private readonly loadingClearWaitMs: number;
  /** Resolved interaction-layer selectors: built-ins plus browser.controls extras. */
  private readonly dropdownOptionSelectors: string;
  private readonly dialogSelectors: string;

  constructor(private readonly options: BrowserCollectorOptions) {
    this.loadingSelectorList = mergedLoadingSelectors(options.extraLoadingSelectors);
    this.loadingSelectors = this.loadingSelectorList.join(",");
    this.loadingClearWaitMs = options.loadingClearWaitMs ?? 5_000;
    this.dropdownOptionSelectors = mergedDropdownOptionSelectors(options.extraDropdownOptionSelectors).join(", ");
    this.dialogSelectors = mergedDialogSelectors(options.extraDialogSelectors).join(", ");
  }

  private async createFreshPage(restoredPages: Page[] = []): Promise<Page> {
    if (!this.context) throw new Error("Browser collector context is not running");
    try {
      const page = await this.context.newPage();
      await page.route("**/*", (route) => this.routeRequest(route));
      this.page = page;
      await Promise.all(restoredPages.filter((candidate) => candidate !== page).map((candidate) => candidate.close().catch(() => undefined)));
      return page;
    } catch (error) {
      if (!isBrowserGoneError(error)) throw error;
      // The browser process died underneath us (heavy plan execution, forced
      // quit, resource exhaustion). Relaunch the persistent profile once and
      // reuse the freshly created page instead of poisoning the whole session.
      this.detectedGone = true;
      await this.restart();
      if (!this.page || this.page.isClosed()) throw error;
      return this.page;
    }
  }

  async start(): Promise<void> {
    if (this.context && !this.detectedGone) return;
    await this.restart();
  }

  /**
   * Verify the browser and the collection page are usable before an
   * operation, relaunching the persistent profile after a crash. The service
   * calls this before every cached-collector use so a dead browser cannot
   * wedge the session.
   */
  async ensureHealthy(): Promise<void> {
    if (!this.context || this.detectedGone) {
      await this.restart();
      return;
    }
    try {
      await this.context.pages();
    } catch (error) {
      if (!isBrowserGoneError(error)) throw error;
      await this.restart();
      return;
    }
    if (!this.page || this.page.isClosed()) await this.createFreshPage();
  }

  /** Relaunch the persistent browser profile after a process crash. */
  async restart(): Promise<void> {
    if (this.restarting) throw new Error("Browser collector is already restarting");
    this.restarting = true;
    try {
      await this.context?.close().catch(() => undefined);
      this.context = undefined;
      this.page = undefined;
      // Give a freshly crashed Chrome process time to release its profile
      // lock before relaunching into the same userDataDir.
      await new Promise((done) => setTimeout(done, 250));
      const { chromium } = await import(playwrightModule()) as typeof import("playwright-core");
      await mkdir(this.options.userDataDir, { recursive: true });
      await mkdir(this.options.artifactDir, { recursive: true });
      const context = await chromium.launchPersistentContext(this.options.userDataDir, {
        ...browserLaunchOptions(this.options.channel, chromium.executablePath?.()),
        // Every capture path, including retries after a browser crash, uses this context.
        headless: true,
        viewport: this.options.viewport ?? { width: 1440, height: 960 },
        locale: this.options.locale,
      }).catch((error: unknown) => {
        if (error instanceof Error && /executable doesn't exist|distribution.*not found/i.test(error.message)) {
          throw new Error("未找到可用的无头浏览器，请检查 browser.channel 或用 COLLECT_I18N_BROWSER_EXECUTABLE 指向本机 Chrome、Chromium 或 Edge");
        }
        throw error;
      });
      context.setDefaultTimeout(this.options.defaultTimeoutMs ?? 15_000);
      // Register before the first app script. Never seed unrelated origins,
      // embedded frames or guessed keys in the persistent browser profile.
      await context.addInitScript(({ origin, chinese, storage }) => {
        if (location.origin !== origin || window !== window.top) return;
        if (chinese) (window as RuntimeWindow).__COLLECT_I18N_ZH_CN__ = true;
        for (const { area, name, value } of storage) {
          try {
            const store = window[area];
            if (/^\s*[\[{]/.test(store.getItem(name) ?? "")) continue;
            store.setItem(name, value);
          } catch { /* Storage may be disabled. */ }
        }
      }, {
        origin: new URL(this.options.baseUrl).origin,
        chinese: Boolean(this.options.sourceTexts),
        storage: this.options.localeStorage ?? [],
      });
      this.context = context;
      // A persistent profile may restore a tab whose previous Vite navigation
      // was interrupted by a crashed service. Reusing that tab can leave a new
      // navigation permanently pending. Preserve cookies/storage, but always
      // collect in a fresh page and discard restored tabs.
      if (this.options.cookies?.length) {
        await context.addCookies(this.options.cookies.map((cookie) => ({
          ...cookie,
          url: this.options.baseUrl,
        })));
      }
      if (this.options.localeCookie) {
        await context.addCookies([{
          name: this.options.localeCookie.name,
          value: this.options.localeCookie.value,
          url: this.options.baseUrl,
        }]);
      }
      this.detectedGone = false;
      await this.createFreshPage(context.pages());
    } finally {
      this.restarting = false;
    }
  }

  async close(): Promise<void> {
    await this.context?.close();
    this.context = undefined;
    this.page = undefined;
    this.detectedGone = false;
  }

  get activePage(): Page {
    if (!this.page) throw new Error("Browser collector is not running");
    return this.page;
  }

  isBlank(): boolean {
    return !this.page || this.page.isClosed() || !this.page.url() || /^about:blank(?:[?#]|$)/.test(this.page.url());
  }

  setMockRules(rules: MockRule[], inspectPending: ReadonlySet<string> = new Set()): void {
    const parsed = mockRulesSchema.parse(rules);
    if (parsed.some(rule => rule.transport === "axios")) {
      throw new CollectorError("plan_step_failed", "Axios 适配器 Mock 需要通过 capture --plan-file 执行完整 TriggerPlan");
    }
    this.useScenario(new PlanScenario(parsed, inspectPending));
  }

  private useScenario(next: PlanScenario): void {
    // A staged journey that names its entry route starts from a known
    // document, even if a previous sweep left that route in another state.
    if (this.rules.length || next.active.length || next.blockUnmockedWrites) this.refreshOnNextOpen = true;
    this.scenario = next;
  }

  private assertNoBlockedWrite(): void {
    const error = this.writeFailure();
    if (error) throw error;
  }

  private writeFailure(): CollectorError | undefined {
    const blocked = this.scenario.blockedWrite;
    if (blocked) return new CollectorError("unmocked_write",
      `已拦截未匹配 Mock 的 ${blocked.method} ${blocked.path}，请核对本阶段的写请求条件`, { blockedWrite: blocked });
  }

  private mockFailure(cause?: Error): CollectorError {
    const mockHits = this.scenario.hits();
    const summary = mockHits.map(hit => `${hit.id}=${hit.count}`).join(", ");
    const missing = !this.scenario.ready;
    const hint = missing
      ? "必需 Mock 未全部命中，请检查请求方法、路径、参数和触发操作"
      : "请检查 Mock 响应结构和词条显示条件";
    return new CollectorError(
      missing ? "mock_not_matched" : "key_not_found",
      `${hint}（${summary}）${cause ? "。" + cause.message : ""}`,
      { ...(cause instanceof CollectorError ? cause.details : {}), mockHits },
    );
  }

  private async routeRequest(route: Route): Promise<void> {
    const request = route.request();
    const scenario = this.scenario;
    const match = scenario.reserve(request, "http", ["xhr", "fetch"].includes(request.resourceType()));
    if (match === "blocked") return route.abort("blockedbyclient");
    if (!match) return route.continue();
    const { rule } = match;
    let served = false;
    try {
      if (rule.delayMs) await new Promise((done) => setTimeout(done, rule.delayMs));
      if (scenario !== this.scenario || !match.active()) return await route.abort();
      await route.fulfill({
        status: rule.status,
        headers: { "content-type": "application/json; charset=utf-8", ...rule.headers },
        body: typeof rule.body === "string" ? rule.body : JSON.stringify(rule.body === undefined ? {} : rule.body),
      });
      // Chromium can acknowledge fulfillment after the application has
      // cancelled a delayed request. Verify in-flight captures in the browser.
      if (match.inspectPending) {
        const response = await request.response().catch(() => null);
        if (!response || request.failure() || response.status() !== rule.status) return;
      }
      served = true;
    } finally { match.finish(served); }
  }

  private locator(value: PlanLocator): Locator {
    return this.buildLocator(this.activePage, value);
  }

  private scopedLocator(scope: Locator, value: PlanLocator): Locator {
    return this.buildLocator(scope, value);
  }

  private buildLocator(root: Page | Locator, value: PlanLocator): Locator {
    if (value.within) root = this.buildLocator(root, value.within);
    const locator = (() => {
      switch (value.kind) {
        case "css": return root.locator(value.value);
        case "role": return root.getByRole(value.value as never, { name: value.name ? markerTolerantRegExp(value.name) : undefined });
        case "text": return value.exact
          ? root.getByText(markerTolerantRegExp(value.value), { exact: true })
          : root.getByText(stripInlineMarkers(value.value), { exact: false });
        case "label": return value.exact
          ? root.getByLabel(markerTolerantRegExp(value.value), { exact: true })
          : root.getByLabel(stripInlineMarkers(value.value), { exact: false });
        case "testId": return root.getByTestId(value.value);
      }
    })();
    return value.index === undefined ? locator : locator.nth(value.index);
  }

  /**
   * Click a plan control. When several controls share the same name and a
   * modal dialog is open (Element Plus message boxes are teleported to
   * <body>), the confirm/action button inside the dialog is almost always the
   * intended target -- sibling row-level buttons that also match are not, and
   * clicking the first of them silently derails the plan.
   */
  private async clickControl(spec: PlanLocator, timeoutMs: number): Promise<void> {
    const page = this.activePage;
    const primary = this.locator(spec);
    const strict = this.scenario.blockUnmockedWrites;
    if (spec.index !== undefined || spec.within) {
      await clickResolvedLocator(primary, timeoutMs, strict);
      return;
    }
    const matchCount = await primary.count().catch(() => 0);
    if (matchCount > 1) {
      // Ambiguity resolution prefers a control inside an open dialog
      // (Element Plus message boxes plus the generic role and other
      // libraries' modal classes, extendable via browser.controls).
      const dialog = page.locator(this.dialogSelectors).last();
      if ((await dialog.count().catch(() => 0)) > 0) {
        const scoped = this.scopedLocator(dialog, spec);
        if ((await scoped.count().catch(() => 0)) > 0) {
          await clickResolvedLocator(scoped, timeoutMs, strict);
          return;
        }
      }
    }
    await clickResolvedLocator(primary, timeoutMs, strict);
  }

  private stepTimeout(timeoutMs?: number): number {
    return timeoutMs ?? this.options.defaultTimeoutMs ?? 15_000;
  }

  private async waitForLocator(step: Extract<ParsedTriggerPlan["steps"][number], { type: "waitForLocator" }>) {
    const locator = this.locator(step.locator);
    const timeout = this.stepTimeout(step.timeoutMs);
    const state = step.state ?? "visible";
    if (state !== "enabled" && state !== "disabled") return locator.waitFor({ state, timeout });
    const until = Date.now() + timeout;
    // Use Playwright semantics for native fieldsets and aria-disabled controls.
    while (Date.now() < until) {
      this.assertNoBlockedWrite();
      await locator.waitFor({ state: "visible", timeout: Math.max(1, until - Date.now()) });
      if (await locator.isEnabled({ timeout: Math.max(1, until - Date.now()) }) === (state === "enabled")) return;
      await this.activePage.waitForTimeout(50);
    }
    throw new CollectorError("plan_step_failed", `等待可见控件状态 ${state} 超时`);
  }

  private async focusControl(spec: PlanLocator, timeoutMs?: number): Promise<void> {
    const locator = this.locator(spec);
    const timeout = this.stepTimeout(timeoutMs);
    await locator.waitFor({ state: "visible", timeout });
    await locator.focus({ timeout });
    // focus() silently succeeds for non-focusable nodes. Never send Space
    // to the previously focused button if the requested canvas ignored it.
    if (!await locator.evaluate(element => element.matches(":focus"), undefined, { timeout })) {
      throw new Error("目标未获得焦点，请选择可聚焦的控件");
    }
  }

  // Component libraries (Element Plus, Ant Design, ...) wrap the native control
  // in a container such as .el-input and attach data-testid to the wrapper.
  // fill/press only operate on the editable control, so resolve to the inner
  // input/textarea when the locator is not itself editable.
  private async resolveEditable(locator: Locator, timeoutMs: number): Promise<Locator> {
    const scope = this.scenario.blockUnmockedWrites ? locator : locator.first();
    await scope.waitFor({ state: "attached", timeout: timeoutMs }).catch(() => undefined);
    const inner = scope.locator('input, textarea, select, [contenteditable="true"]').first();
    if ((await inner.count().catch(() => 0)) > 0) {
      await inner.waitFor({ state: "visible", timeout: timeoutMs }).catch(() => undefined);
      return inner;
    }
    return scope;
  }

  private async fillInput(locator: Locator, value: string, timeoutMs?: number): Promise<void> {
    const timeout = this.stepTimeout(timeoutMs);
    await (await this.resolveEditable(locator, timeout)).fill(value, { timeout });
  }

  // Custom selects are not native SELECT elements, so selectOption cannot target
  // them. Open the dropdown and click the option whose visible label matches the
  // value (exact first, then substring). Native selects still use selectOption.
  private async selectOption(locator: Locator, value: string, timeoutMs?: number): Promise<void> {
    const timeout = this.stepTimeout(timeoutMs);
    const scope = this.scenario.blockUnmockedWrites ? locator : locator.first();
    const tagName = await scope.evaluate((el) => el.tagName).catch(() => "");
    if (tagName === "SELECT") {
      await scope.selectOption(value, { timeout });
      return;
    }
    await this.chooseCustomOption(scope, value, timeout);
  }

  private async chooseCustomOption(locator: Locator, value: string, timeoutMs: number): Promise<void> {
    const page = this.activePage;
    await clickResolvedLocator(locator, timeoutMs, this.scenario.blockUnmockedWrites);
    // Built-in option selectors (Element Plus, ARIA roles, Ant/naive/Arco
    // classes) plus any project-supplied browser.controls extras.
    const options = page.locator(this.dropdownOptionSelectors);
    let match = options.getByText(markerTolerantRegExp(value), { exact: true });
    if ((await match.count().catch(() => 0)) === 0) {
      match = options.filter({ hasText: stripInlineMarkers(value) });
    }
    if ((await match.count().catch(() => 0)) === 0) {
      // Some libraries render option labels as nested spans that exclude the
      // container from text filters: match the visible leaf text anywhere
      // inside floating panels and click its option container.
      const panelOption = page.locator(
        '[class*="dropdown"]:visible, [class*="popper"]:visible, [class*="popover"]:visible, [role="listbox"]:visible',
      ).getByText(stripInlineMarkers(value), { exact: true }).first();
      if ((await panelOption.count().catch(() => 0)) > 0) {
        await panelOption.click({ timeout: timeoutMs });
        return;
      }
    }
    await match.first().click({ timeout: timeoutMs });
  }

  private sameOriginUrl(path: string): string {
    return resolveProjectUrl(path, this.options);
  }

  private assertSameOrigin(page: Page = this.activePage): void {
    const current = page.url();
    if (current === "about:blank") return;
    const actual = new URL(current);
    const expected = new URL(this.options.baseUrl);
    if (actual.origin !== expected.origin) {
      throw new CollectorError(
        "navigation_out_of_origin",
        `TriggerPlan left the project origin: ${actual.origin}`,
        { actual: actual.origin, expected: expected.origin },
      );
    }
  }

  /** Diagnostics are evidence for replanning, never screenshot evidence.
   * Do not copy DOM text, inputs, URLs or request bodies into the report. */
  private async failureContext(page: Page, target: string, step?: ParsedTriggerPlan["steps"][number]) {
    this.assertSameOrigin(page);
    const goal = step?.type === "waitForKey" ? step.key : target;
    // Large pages can take several renders to produce a snapshot. Bound
    // the optional locator inspection separately to preserve marker results.
    const { keys, targetState } = await bounded(page.evaluate(key => {
      const api = (window as RuntimeWindow).__COLLECT_I18N__;
      // One snapshot includes hidden bindings. The visible-only API cannot
      // distinguish a collapsed panel from a branch that never rendered.
      const snapshots = api?.getSnapshot?.();
      const markers = (snapshots ?? api?.targets?.() ?? []).filter(t => t.kind === "marker");
      const mounted = markers.filter(t => t.key === key);
      const visible = mounted.filter(t => t.visible);
      const inViewport = markers.filter(t => t.visible && t.rect && t.rect.width > 0 && t.rect.height > 0 &&
        t.rect.x + t.rect.width > 0 && t.rect.y + t.rect.height > 0 &&
        t.rect.x < innerWidth && t.rect.y < innerHeight);
      const attributes = mounted.flatMap(t => t.attribute && /^(?:aria-[a-z]+|alt|title|placeholder|label|value)$/.test(t.attribute)
        ? [t.attribute] : []);
      return {
        keys: [...new Set(inViewport.flatMap(t => t.key && t.key.length <= 500 ? [t.key] : []))].slice(0, 2_000),
        targetState: snapshots ? {
          key, mounted: mounted.length, visible: visible.length, inViewport: inViewport.filter(t => t.key === key).length,
          attributes: [...new Set(attributes)].slice(0, 8),
        } : undefined,
      };
    }, goal), 1_500, "词条诊断超时");
    const visibleKeys = relatedKeys(keys.filter(key => this.options.sourceTexts?.has(key) ?? true), goal);
    if (!step || !("locator" in step) || !step.locator) return { visibleKeys, targetState };
    const locatorState = await bounded(this.buildLocator(page, step.locator).evaluateAll(nodes => ({
      matches: nodes.length,
      visible: nodes.filter(node => node.checkVisibility({ visibilityProperty: true })).length,
      disabled: nodes.filter(node => node.matches(":disabled,[aria-disabled=true]")).length,
    })), 500, "控件诊断超时").catch(() => undefined);
    return { visibleKeys, targetState, locatorState };
  }

  async executePlan(
    rawPlan: TriggerPlan,
    source: CollectedEvidence["source"] = "agent",
    onCheckpoint?: (finishBy: number) => Promise<void>,
  ): Promise<CollectedEvidence> {
    const plan = parseTriggerPlan(rawPlan);
    const executingPage = this.activePage;
    const clipboardStep = plan.steps.findIndex(isClipboardStep);
    let clipboard: PlanClipboard | undefined;
    let releaseTimer: Awaited<ReturnType<typeof extendNextTimer>> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const headers = plan.steps.filter(step => step.type === "stage");
    const { timeoutMs: deadlineMs, blockUnmockedWrites, usesAxios } = planSettings(plan, this.options.planTimeoutMs);
    const scenario = new PlanScenario(
      plan.mocks, new Set(plan.steps.flatMap(step => step.type === "waitForMockPending" ? [step.id] : [])),
      blockUnmockedWrites, true,
    );
    let detachAxios: (() => Promise<void>) | undefined;
    // Mount-time data must be in force before an implicit initial navigation.
    if (headers[0]) scenario.enter(headers[0]);
    let stageStart = 0;
    const isFinalStage = () => scenario.stageId === headers.at(-1)?.id;
    // Reserve time for later stages, input cleanup and the primary screenshot.
    const finishBy = Date.now() + deadlineMs - Math.min(this.stepTimeout(), deadlineMs / 4);
    let closingPage: Promise<void> | undefined;
    const assertActive = () => {
      // An old checkpoint callback may resume after the deadline has already
      // closed the original page and a new plan owns this collector.
      if (closingPage || this.scenario !== scenario) throw new CollectorError("plan_deadline", "计划已终止");
      this.assertNoBlockedWrite();
    };
    const collectSiblings = async () => {
      assertActive();
      const now = Date.now();
      const remaining = Math.max(1, headers.length - scenario.completedStages.length);
      if (onCheckpoint && now < finishBy) await onCheckpoint(now + (finishBy - now) / remaining);
      assertActive();
    };
    let failedStep = { index: 0, type: "open" };
    let heldPoint: { x: number; y: number } | undefined;
    let heldKey: string | undefined;
    let primaryFrame: VerifiedFrame | undefined;
    let lastWait: { index: number; target: LiveTarget } | undefined;
    let pendingRequest: MockRequest | undefined;
    let frameRequest: MockRequest | undefined;
    // Explicit capture freezes the first matching frame. An implicit probe
    // on release only qualifies for the terminal interaction.
    const finalInteraction = plan.steps.findLastIndex(step =>
      step.type !== "capture" && !(step.type === "waitForKey" && step.key === plan.targetKey));
    const requireMocks = async () => {
      // Give newly initiated requests a short grace period, then wait only
      // for responses actually in flight. Never advance past a missing rule.
      const grace = Date.now() + 1_000;
      while (scenario.active.some(entry => !entry.rule.optional && !entry.count && (entry.pending.size || Date.now() < grace))) {
        assertActive();
        await executingPage.waitForTimeout(50);
      }
      if (!scenario.ready) throw this.mockFailure();
    };
    const checkpoint = async (primary: boolean, pending?: MockRequest, located?: LiveTarget) => {
      this.assertSameOrigin(executingPage);
      assertActive();
      // Normal checkpoints may precede a later required request. A loading
      // checkpoint may defer verification only for its exact in-flight mock.
      if (pending) {
        if (pending.state !== "pending" || this.rules.some(({ rule, count }) =>
          !rule.optional && !count && rule.id !== pending.id)) {
          throw new CollectorError("mock_not_matched", `Mock ${pending.id} 已结束或其他必需 Mock 尚未命中，请检查请求顺序和 delayMs`);
        }
      } else if (!this.scenario.ready) return;
      // A key can occur in both preview and final views. Only the final
      // stage may authorize the primary frame, even when the text is identical.
      if (primary && isFinalStage() && !primaryFrame) {
        // A direct waitForKey → capture already has a tracked live node.
        // Revalidate it at the paint gates without a second full-page scan.
        const target = located?.markerId && located.key === plan.targetKey
          ? located : (await this.captureVisibleTargets([plan.targetKey], executingPage))[0];
        if (target) {
          primaryFrame = await this.renderFrame(target, source, plan, !!pending);
          if (pending && pending.state !== "pending") throw new CollectorError("mock_not_matched",
            `Mock ${pending.id} 在截图完成前已结束，请增大 delayMs`);
          frameRequest = pending;
        } else if (pending) {
          throw new CollectorError("key_not_found", `等待 Mock ${pending.id} 响应时没有可见的 ${plan.targetKey}`);
        }
      }
      if (!pending) await collectSiblings();
    };
    const probe = async (primary: boolean) => {
      try {
        await checkpoint(primary);
      } catch (error) {
        // An animated hint may disappear or move during an automatic probe.
        // Retain the regular post-interaction pass. Explicit capture still
        // reports the exact error to the caller.
        if (!["key_not_found", "target_changed"].includes(collectorErrorCode(error) ?? "")) throw error;
      }
    };
    const beforeRelease = async (primary: boolean) => {
      // Allow pointer handlers and the framework's next paint to finish.
      await executingPage.waitForTimeout(50);
      await probe(primary);
    };
    const execution = (async () => {
      this.useScenario(scenario);
      if (usesAxios) {
        detachAxios = await attachAxiosMocks(executingPage, new URL(this.options.baseUrl).origin, scenario);
        assertActive();
      }
      if (clipboardStep >= 0) {
        this.assertSameOrigin(executingPage);
        failedStep = { index: clipboardStep + 1, type: plan.steps[clipboardStep]!.type };
        clipboard = new PlanClipboard(executingPage, new URL(this.options.baseUrl).origin);
        await clipboard.begin();
        failedStep = { index: 0, type: "open" };
      }
      // Keep fast route reuse for ordinary plans. A leading navigation
      // already initializes the document and must not consume a once rule twice.
      const firstIndex = headers.length ? 1 : 0;
      const first = plan.steps[firstIndex];
      const navigation = plan.steps.slice(firstIndex).find(step => step.type !== "setClipboard");
      const startsOnRoute = navigation?.type === "goto" && navigation.path === plan.route;
      let opened = false;
      // An adapter can be captured only at module initialization. Remount an
      // action-first manual plan even if its first Axios rule is in a later stage.
      const route = plan.route ?? (usesAxios && navigation?.type !== "goto" ? (this.isBlank() ? "/" : executingPage.url()) : undefined);
      if (route && !startsOnRoute &&
          (this.refreshOnNextOpen || !sameRouteUrl(executingPage.url(), route, this.options))) {
        await this.open(route);
        opened = true;
      }

      for (const [index, step] of plan.steps.entries()) {
        if (index < firstIndex) continue;
        assertActive();
        failedStep = { index: index + 1, type: step.type };
        if (opened && step === first && step.type === "reload") continue;
        this.assertSameOrigin();
        switch (step.type) {
          case "stage": {
            await requireMocks();
            const inFlight = scenario.pendingAtBoundary();
            while (inFlight.some(request => request.state === "pending")) {
              assertActive();
              await executingPage.waitForTimeout(25);
            }
            if (plan.steps[index - 1]?.type !== "capture") await collectSiblings();
            assertActive();
            scenario.enter(step);
            stageStart = index;
            break;
          }
          case "goto": {
            // A fragment-only navigation would skip mount-time reads of the seed.
            if (index > firstIndex && step === navigation) this.refreshOnNextOpen = true;
            await this.open(step.path);
            break;
          }
          case "click": await this.clickControl(step.locator, this.stepTimeout(step.timeoutMs)); break;
          case "fill": await this.fillInput(this.locator(step.locator), step.value, step.timeoutMs); break;
          case "setClipboard": case "copy": case "paste": case "waitForClipboard": {
            await clipboard!.perform(step, this.stepTimeout(step.timeoutMs), spec => this.buildLocator(executingPage, spec));
            break;
          }
          case "press": await (await this.resolveEditable(this.locator(step.locator), this.stepTimeout(step.timeoutMs))).press(step.key, { timeout: step.timeoutMs }); break;
          case "select": await this.selectOption(this.locator(step.locator), step.value, step.timeoutMs); break;
          case "hover": await this.locator(step.locator).hover({ timeout: step.timeoutMs }); break;
          case "focus": await this.focusControl(step.locator, step.timeoutMs); break;
          case "blur": await this.locator(step.locator).blur({ timeout: this.stepTimeout(step.timeoutMs) }); break;
          case "keyDown":
            if (step.locator) await this.focusControl(step.locator, step.timeoutMs);
            heldKey = step.key;
            await executingPage.keyboard.down(step.key);
            break;
          case "keyUp":
            if (plan.steps[index - 1]?.type !== "capture" || !primaryFrame) await beforeRelease(index === finalInteraction);
            await executingPage.keyboard.up(step.key);
            heldKey = undefined;
            break;
          case "mouseDown": {
            const start = await performGesture(executingPage, step, spec => this.locator(spec), this.stepTimeout(step.timeoutMs));
            if (!start) throw new Error("mouseDown did not return a pointer position");
            heldPoint = start;
            break;
          }
          case "mouseMove":
            heldPoint = await moveHeldMouse(executingPage, step, spec => this.locator(spec), this.stepTimeout(step.timeoutMs), heldPoint!);
            break;
          case "mouseUp":
            if (plan.steps[index - 1]?.type !== "capture" || !primaryFrame) {
              const followedByKeyUp = index + 1 === finalInteraction && plan.steps[finalInteraction]?.type === "keyUp";
              await beforeRelease(index === finalInteraction || followedByKeyUp);
            }
            await executingPage.mouse.up();
            heldPoint = undefined;
            break;
          case "drag": {
            // Prefer the normal post-drop frame for already visible keys.
            const newlyVisible = index === finalInteraction && !(await this.captureVisibleTargets([plan.targetKey])).length;
            await performGesture(executingPage, step, spec => this.locator(spec), this.stepTimeout(step.timeoutMs),
              () => beforeRelease(newlyVisible));
            break;
          }
          case "wheel": case "clickAt": case "hoverAt": case "doubleClick": case "rightClick":
            await performGesture(executingPage, step, spec => this.locator(spec), this.stepTimeout(step.timeoutMs));
            break;
          case "waitForLocator": await this.waitForLocator(step); break;
          case "waitForMockPending": {
            const entry = this.rules.find(item => item.rule.id === step.id)!;
            const until = Date.now() + this.stepTimeout(step.timeoutMs);
            while (!entry.pending.size) {
              assertActive();
              if (Date.now() >= until) throw new CollectorError("mock_not_matched",
                `未发现等待响应的 Mock ${step.id}，请检查请求条件和 delayMs`);
              await executingPage.waitForTimeout(25);
            }
            pendingRequest = entry.pending.values().next().value;
            break;
          }
          case "waitForMock": {
            const entry = this.rules.find(item => item.rule.id === step.id)!;
            const until = Date.now() + this.stepTimeout(step.timeoutMs);
            while (entry.count < (step.count ?? 1) || (frameRequest?.id === step.id && frameRequest.state === "pending")) {
              assertActive();
              if (frameRequest?.id === step.id && frameRequest.state === "failed") {
                throw new CollectorError("mock_not_matched", `截图时的 Mock ${step.id} 请求未完成`);
              }
              if (Date.now() >= until) throw new CollectorError("mock_not_matched",
                `等待 Mock ${step.id} 超时，已完成 ${entry.count}/${step.count ?? 1} 次`);
              await executingPage.waitForTimeout(50);
            }
            if (pendingRequest?.id === step.id) pendingRequest = undefined;
            break;
          }
          case "explore": {
            const max = Math.min(step.maxSteps ?? 16, this.options.sweep?.maxInteractions ?? 60);
            for (let round = 0; round <= max; round++) {
              assertActive();
              // The entry control may itself be created by a slow mocked
              // read. Wait for in-flight prerequisites only: later requests
              // can require clicking that very control.
              const until = Date.now() + 10_500;
              do {
                while (this.rules.some(entry => !entry.rule.optional && entry.pending.size && !entry.count) && Date.now() < until) {
                  await executingPage.waitForTimeout(50);
                }
                await this.inspectRuntimeSettled(2_000, 1_200, 250);
              } while (this.rules.some(entry => !entry.rule.optional && entry.pending.size && !entry.count) && Date.now() < until);
              if (this.scenario.ready) {
                if (isFinalStage() && (await this.captureVisibleTargets([plan.targetKey])).length) break;
                await collectSiblings();
              }
              if (round === max) break;
              const advanced = await this.interactionSweepStep(undefined, () => probe(index === finalInteraction));
              if (!advanced || primaryFrame) break;
            }
            break;
          }
          case "extendTimer":
            releaseTimer = await extendNextTimer(executingPage, step.fromMs, step.toMs);
            break;
          case "wait": await this.activePage.waitForTimeout(step.milliseconds); break;
          case "waitForKey":
            if (!primaryFrame || index <= finalInteraction || step.key !== plan.targetKey) {
              lastWait = { index, target: await this.waitForKey(step.key, step.timeoutMs, executingPage, !heldPoint && !heldKey) };
            }
            break;
          case "waitForText": await this.activePage.getByText(stripInlineMarkers(step.text)).first().waitFor({ state: "visible", timeout: step.timeoutMs }); break;
          case "capture":
            if (releaseTimer) {
              const release = releaseTimer;
              releaseTimer = undefined;
              if (!await release()) throw new CollectorError("timer_not_matched",
                "未命中指定的 setTimeout，请核对触发动作和源码中的延时");
            }
            if (scenario.stageId && !pendingRequest && !scenario.ready) await requireMocks();
            await checkpoint(true, pendingRequest, lastWait?.index === index - 1 ? lastWait.target : undefined);
            pendingRequest = undefined;
            break;
          case "reload":
            this.refreshOnNextOpen = true;
            await this.open(this.activePage.url());
            break;
        }
        this.assertSameOrigin();
        assertActive();
      }

      failedStep = { index: plan.steps.length + 1, type: "capture" };
      if (primaryFrame) {
        // The bytes stay in memory until this exact request has fulfilled,
        // all required mock rules passed, and all cleanup steps succeeded.
        while (frameRequest?.state === "pending") await executingPage.waitForTimeout(25);
        if (frameRequest?.state === "failed") throw new CollectorError("mock_not_matched", `截图时的 Mock ${frameRequest.id} 请求未完成`);
        if (!scenario.ready) throw this.mockFailure();
        if (scenario.blockUnmockedWrites && (frameRequest || plan.steps.at(-1)?.type !== "capture")) await collectSiblings();
        return this.saveFrame(primaryFrame);
      }
      const target = await this.waitForKey(plan.targetKey, 10_000);
      // A visible marker may predate the response (e.g. an empty-state
      // placeholder). Wait for delayed responses, then re-read the live DOM.
      await requireMocks();
      if (scenario.blockUnmockedWrites) {
        const frame = await this.renderFrame(await this.liveTarget(target.key), source, plan);
        await collectSiblings();
        return this.saveFrame(frame);
      }
      return this.capture(target, source, plan);
    })();
    // When the deadline wins the race the losing execution keeps running in
    // the background (Playwright waits cannot be cancelled) and will reject
    // once the closed page surfaces the loss. Without an observer that
    // rejection becomes an unhandledRejection and can crash the service
    // process; the race below still surfaces the error when execution wins.
    execution.catch(() => undefined);
    try {
      return await Promise.race([
        execution,
        new Promise<CollectedEvidence>((_resolve, reject) => {
          timer = setTimeout(() => {
            closingPage = executingPage.close().catch(() => undefined);
            reject(new CollectorError(
              "plan_deadline",
              `TriggerPlan exceeded its ${deadlineMs}ms execution deadline`,
              { key: plan.targetKey, deadlineMs },
            ));
          }, deadlineMs);
        }),
      ]);
    } catch (error) {
      if (!(error instanceof Error) || isBrowserGoneError(error)) throw error;
      if (timer) clearTimeout(timer);
      const failure = this.writeFailure() ?? error;
      const cause = this.rules.length && (collectorErrorCode(failure) === "key_not_found" ||
        (failure.name === "TimeoutError" && !scenario.ready))
        ? this.mockFailure(failure) : failure;
      const context = !closingPage && !executingPage.isClosed()
        ? await this.failureContext(executingPage, plan.targetKey, plan.steps[failedStep.index - 1]).catch(() => ({}))
        : {};
      const details = {
        ...(cause instanceof CollectorError ? cause.details : {}),
        failedStep, mockHits: scenario.hits(), missingMockIds: scenario.missing, requests: scenario.requests, ...context,
        ...(scenario.stageId ? {
          stageId: scenario.stageId, stageStep: Math.max(0, failedStep.index - stageStart - 1),
          completedStages: scenario.completedStages,
        } : {}),
      };
      const prefix = failedStep.index === 0 ? "打开页面" : `第 ${failedStep.index} 步 ${failedStep.type}`;
      const stage = scenario.stageId ? `阶段 ${scenario.stageId}，` : "";
      // Playwright call logs may include form values and DOM snapshots.
      const reason = blockUnmockedWrites ? browserDiagnostic(cause.message) : cause.message;
      throw new CollectorError(collectorErrorCode(cause) ?? "plan_step_failed", `${stage}${prefix}：${reason}`, details);
    } finally {
      if (timer) clearTimeout(timer);
      // Release on the original page, with mocks still installed in case
      // pointerup commits the drop. Never carry a press across plans.
      if (closingPage) await closingPage;
      if (releaseTimer) await releaseTimer().catch(() => undefined);
      if (heldPoint && !executingPage.isClosed()) {
        await executingPage.mouse.up().catch(() => executingPage.close().catch(() => undefined));
      }
      if (heldKey && !executingPage.isClosed()) {
        await executingPage.keyboard.up(heldKey).catch(() => executingPage.close().catch(() => undefined));
      }
      if (clipboard) {
        try {
          await bounded(clipboard.end(), 5_000, "清理剪贴板超时");
        } catch {
          // A failed cleanup must never expose stale data to a subsequent plan.
          await executingPage.context().close().catch(() => undefined);
        }
      }
      // Retire the simulated document before dropping the write guard. This
      // also cancels queued autosaves without clearing the login profile.
      if (scenario.blockUnmockedWrites && !executingPage.isClosed()) {
        await executingPage.goto("about:blank", { timeout: 2_000 })
          .catch(() => executingPage.close().catch(() => undefined));
      }
      if (detachAxios) await detachAxios().catch(() => executingPage.close().catch(() => undefined));
      this.setMockRules([]);
      if (this.context && (!this.page || this.page.isClosed())) {
        try { await this.createFreshPage(); }
        catch { /* browser died while recovering; the next operation heals via ensureHealthy */ }
      }
    }
  }

  /**
   * One-shot deterministic login for gated apps (R-login). Runs only when
   * the caller passes credentials; resolves selectors with sane defaults,
   * skips entirely when the app did not redirect to the login path (already
   * authenticated), and waits for the redirect back out of the login route.
   * Credentials come from the service config or the
   * COLLECT_I18N_LOGIN_USERNAME / COLLECT_I18N_LOGIN_PASSWORD environment
   * variables.
   */
  async performLogin(login: {
    path?: string;
    usernameSelector?: string;
    passwordSelector?: string;
    submitSelector?: string;
    username?: string;
    password?: string;
  }): Promise<boolean> {
    const username = process.env.COLLECT_I18N_LOGIN_USERNAME || login.username;
    const password = process.env.COLLECT_I18N_LOGIN_PASSWORD || login.password;
    if (!username || !password) return false;
    this.assertSameOrigin();
    const loginPath = login.path ?? "/login";
    await this.open(loginPath);
    if (!this.activePage.url().toLowerCase().includes(loginPath.toLowerCase())) {
      return false; // Already authenticated: no redirect to the login route.
    }
    const timeout = 10_000;
    // The first fill runs inside the retry loop below so an app that
    // auto-authenticates (or bounces the route) mid-fill lands in the
    // graceful "loginFormPresent=false && !onLoginRoute" path instead of throwing.

    // Cold Vite dev servers re-optimize dependencies on the first submit and
    // hard-reload the page, which can swallow the login redirect. Retry the
    // bounded form flow before declaring the login stuck. Success means the
    // login FORM disappeared or the URL left the login route — some apps
    // keep a login-ish URL or hash while the dashboard already mounts.
    const passwordLocator = this.activePage.locator(login.passwordSelector ?? 'input[type="password"]').first();
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const userLocator = this.activePage.locator(login.usernameSelector ?? 'input[type="text"], input[name*="user" i]').first();
      try {
        await userLocator.fill(username, { timeout });
        await passwordLocator.fill(password, { timeout });
      } catch (error) {
        // The app may have left the login route on its own (auto-login,
        // bounced session, guard redirect): that means we ARE authenticated
        // and the form flow is moot. Diagnostics still land in the log for
        // genuinely stuck forms.
        const state = await this.activePage.evaluate(() => ({
          url: location.href,
          loginFormPresent: !!document.querySelector('.login-form, form[action*="login"], input[type="password"]'),          inputs: [...document.querySelectorAll("input")].slice(0, 8).map((el) => ({
            id: el.id, disabled: el.disabled, type: el.type,
            placeholder: el.placeholder, form: el.closest("form")?.className ?? null,
          })),
          messages: document.querySelectorAll(".el-message").length,
        })).catch(() => ({ url: this.activePage.url(), loginFormPresent: true, inputs: [], messages: -1 }));
        console.error("[collect-i18n] login fill failed", JSON.stringify(state));
        const rawUrl = typeof state.url === "string" ? state.url : this.activePage.url();
        const hashIndex = rawUrl.indexOf("#");
        const routePart = hashIndex >= 0 ? rawUrl.slice(hashIndex + 1) : new URL(rawUrl).pathname;
        const onLoginRoute = routePart.toLowerCase().includes(loginPath.toLowerCase());
        if (state.loginFormPresent === false && !onLoginRoute) {
          await this.waitForLoadingCleared();
          return true;
        }
        throw error;
      }
      await this.activePage.locator(login.submitSelector ?? 'button[type="submit"], .el-button--primary, .ant-btn-primary, .arco-btn-primary, .n-button--primary-type').first().click({ timeout });
      // Bounded wait for the app to leave the login form.
      const startedAt = Date.now();
      while (Date.now() - startedAt < 15_000) {
        const formStillVisible = await passwordLocator.isVisible().catch(() => false);
        // Hash-router apps keep the document path (often the login path
        // itself) and change the fragment on navigation: compare the
        // fragment when present, the pathname otherwise.
        const rawUrl = this.activePage.url();
        const hashIndex = rawUrl.indexOf("#");
        const routePart = hashIndex >= 0
          ? rawUrl.slice(hashIndex + 1)
          : new URL(rawUrl).pathname;
        const onLoginRoute = routePart.toLowerCase().includes(loginPath.toLowerCase());
        if (!formStillVisible || !onLoginRoute) {
          await this.waitForLoadingCleared();
          return true;
        }
        await new Promise((done) => setTimeout(done, 200));
      }
    }
    throw new CollectorError("login_timeout", `Login form still visible after the retry budget`, { url: this.activePage.url() });
  }

  async open(path = "/", page: Page = this.activePage): Promise<void> {
    // Some apps decide the rendered language from a cookie on every load.
    // Re-apply it on each navigation so a cleared/stale profile cannot switch
    // the UI away from the source locale mid-run.
    await this.applyLocaleCookie();
    const diagnostic: { error?: string } = {};
    const onPageError = (error: Error) => {
      if (!diagnostic.error || !setupFailurePattern.test(diagnostic.error)) {
        diagnostic.error = browserDiagnostic(error.message);
      }
    };
    const onConsole = (entry: ConsoleMessage) => {
      if (entry.type() !== "error") return;
      const text = entry.text();
      if (setupFailurePattern.test(text) || (!diagnostic.error && /i18n|Composer|failed to (?:resolve|import|fetch dynamically imported) module/i.test(text))) {
        diagnostic.error = browserDiagnostic(text);
      }
    };
    // A module may fail before the bootstrap can publish any window fields.
    // Subscribe before navigation and never carry errors across route visits.
    page.on("pageerror", onPageError);
    page.on("console", onConsole);
    try {
      const fresh = page === this.page && this.refreshOnNextOpen;
      await this.navigateAndWait(path, page, diagnostic, fresh);
      if (fresh) this.refreshOnNextOpen = false;
      if (this.options.sourceTexts) {
        const probe = await this.probeLocale(page, true);
        if (localeIssue(this.options.sourceTexts, probe)) {
          // Some apps only load messages for the URL-selected language.
          // Retry once at navigation time, never reload a dialog mid-capture.
          const retry = chineseRoute(page.url());
          if (retry !== page.url()) {
            await this.applyLocaleCookie();
            await this.navigateAndWait(retry, page, diagnostic);
            await this.probeLocale(page, true);
          }
        }
      }
    } finally {
      page.off("pageerror", onPageError);
      page.off("console", onConsole);
    }
  }

  private async probeLocale(page: Page, selectChinese: boolean): Promise<LocaleProbe> {
    this.assertSameOrigin(page);
    return bounded(page.evaluate(async (select) => {
      const capture = (window as RuntimeWindow).__COLLECT_I18N_KEYS__;
      const before = capture?.locales?.() ?? [];
      const states = select ? capture?.locales?.(true) ?? before : before;
      if (states.some((state, i) => state.active !== before[i]?.active)) {
        // Let Composer updates and the post-translation scanner flush.
        await new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())));
      }
      return {
        locales: select ? capture?.locales?.() ?? states : states,
        samples: capture?.registry?.sampleViewport?.() ?? [],
      };
    }, selectChinese), 3_000, "检查界面语言超时");
  }

  private async verifyCaptureFrame(expected: LiveTarget): Promise<void> {
    const target = await this.liveTarget(expected.key, expected);
    const catalog = this.options.sourceTexts;
    if (!catalog) return;
    const issue = localeIssue(catalog, await this.probeLocale(this.activePage, false), target);
    if (issue) {
      throw new CollectorError("locale_mismatch",
        `${issue}，已跳过截图。请核对语言偏好，或用交互计划切换至简体中文后重试。`,
        { key: target.key });
    }
  }

  private async navigateAndWait(path: string, page: Page, diagnostic: { error?: string }, fresh = false): Promise<void> {
    const navigationTimeout = Math.max(90_000, (this.options.defaultTimeoutMs ?? 15_000) * 6);
    const destination = this.sameOriginUrl(path);
    const options = {
      // `domcontentloaded` is allowed to remain pending when a transformed
      // module stalls. Commit first, then perform our own bounded readiness
      // probe so failures are actionable and cannot wedge the service.
      waitUntil: "commit",
      // Vite's first transform on a real project is often materially slower
      // than subsequent locator operations. Keep navigation bounded, but do
      // not reuse the short per-action timeout for the initial compilation.
      timeout: navigationTimeout,
    } as const;
    if (fresh && page.url() === destination) {
      await page.reload(options);
    } else {
      // Playwright goto on a different fragment of the same document only
      // fires hashchange. Leave it first so mount-time requests run once.
      if (fresh && page.url().split("#")[0] === destination.split("#")[0]) {
        await page.goto("about:blank", options);
      }
      await page.goto(destination, options);
    }
    const startedAt = Date.now();
    let setup: RuntimeWindow["__COLLECT_I18N_SETUP__"];
    while (Date.now() - startedAt < navigationTimeout) {
      const state = await bounded(page.evaluate(() => {
        const view = window as RuntimeWindow;
        return {
          ready: document.readyState !== "loading" && Boolean(view.__COLLECT_I18N__),
          setup: view.__COLLECT_I18N_SETUP__,
          error: view.__COLLECT_I18N_SETUP_ERROR__,
        };
      }), 2_000, "Page became unresponsive during collector readiness check").catch(() => undefined);
      if (state?.ready) {
        // The runtime can install before a lazy route chunk mounts.
        await this.settleNavigation(page);
        return;
      }
      setup = state?.setup ?? setup;
      if (typeof state?.error === "string" && state.error) diagnostic.error = browserDiagnostic(state.error);
      if (setup === "missing-export" || setup === "attach-failed" || setup === "factory-failed") break;
      if (diagnostic.error && setupFailurePattern.test(diagnostic.error)) break;
      await new Promise((done) => setTimeout(done, 125));
    }
    const hints = {
      "missing-export": "找不到配置的 i18n 实例，请检查 i18n.exportName 或将 i18n.module 设为 auto",
      "attach-failed": "已创建 i18n 实例，但无法安装翻译标记，请检查 Vue I18n 的 postTranslation 接口",
      "factory-failed": "createI18n 调用失败，请检查应用的 Vue I18n 初始化配置",
      "factory-loaded": "已加载 vue-i18n，但未观察到 createI18n 调用，请检查应用入口或显式指定 i18n.module",
    };
    const reason = (setup && hints[setup]) || "未加载采集模块，请检查 Vite 入口和 i18n.module，自动模式需要应用从 vue-i18n 导入 createI18n";
    const current = new URL(page.url());
    const url = current.origin + current.pathname;
    const browserError = diagnostic.error;
    throw new CollectorError(
      "collector_not_ready",
      `${reason} (${url})${browserError ? ` — ${browserError}` : ""}`,
      { url, setup, browserError },
    );
  }

  /**
   * Best-effort locale cookie injection before a navigation. Never throws:
   * a cookie that fails to set must not block collection of an app that does
   * not use cookies for locale selection.
   */
  private async applyLocaleCookie(): Promise<void> {
    const cookie = this.options.localeCookie;
    if (!cookie || !this.context) return;
    try {
      await this.context.addCookies([{ ...cookie, url: this.options.baseUrl }]);
    } catch { /* non-fatal */ }
  }

  /**
   * Wait for a navigation to fully settle before taking a snapshot or
   * screenshot. A page is settled when all three hold:
   * - document.readyState is past "loading";
   * - no pending runtime descriptors remain (async service invocations);
   * - no visible loading/skeleton overlay is painted, and no new JS/CSS
   *   resources have been fetched for a short quiet window (covers lazy route
   *   chunk imports that the runtime cannot see).
   * Bounded: a permanently animated page yields after the timeout instead of
   * wedging the collector.
   */
  private async settleNavigation(page: Page = this.activePage, timeoutMs = 6_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    let previousResourceCount = -1;
    let resourceChangedAt = Date.now();
    let cleanSince = -1;
    while (Date.now() < deadline) {
      const state = await bounded(
        page.evaluate((loadingSelectors) => {
          const runtimeWindow = window as RuntimeWindow & { __COLLECT_I18N_PENDING__?: unknown[] };
          let loadingCount = 0;
          for (const element of document.querySelectorAll<HTMLElement>(loadingSelectors)) {
            if (element.getClientRects().length > 0) loadingCount += 1;
          }
          return {
            ready: document.readyState,
            pending: runtimeWindow.__COLLECT_I18N_PENDING__?.length ?? 0,
            loadingCount,
            resourceCount: performance.getEntriesByType("resource").length,
          };
        }, this.loadingSelectors),
        1_500,
        "Page became unresponsive during inspection settle",
      ).catch(() => undefined);
      if (!state) {
        cleanSince = -1;
        await new Promise((done) => setTimeout(done, 150));
        continue;
      }
      // A plan for the initial loading message must enter before it unmounts.
      if (state.ready !== "loading" && this.rules.some(entry => entry.inspectPending && entry.pending.size)) return;
      if (state.resourceCount !== previousResourceCount) {
        previousResourceCount = state.resourceCount;
        resourceChangedAt = Date.now();
      }
      const clean =
        state.ready !== "loading" &&
        state.pending === 0 &&
        state.loadingCount === 0;
      if (!clean) {
        cleanSince = -1;
      } else if (cleanSince < 0) {
        cleanSince = Date.now();
      }
      if (cleanSince >= 0) {
        const cleanFor = Date.now() - cleanSince;
        const resourcesQuiet = Date.now() - resourceChangedAt >= 300;
        // Two consecutive clean samples (>=300ms) settle immediately when the
        // resource stream is quiet; a polling page that keeps fetching must
        // not stall the collector, so settle after a bounded 1s grace.
        if (cleanFor >= 300 && (resourcesQuiet || cleanFor >= 1_000)) return;
      }
      await new Promise((done) => setTimeout(done, 150));
    }
  }

  /**
   * Best-effort wait until no visible loading/skeleton overlay remains (F3).
   * Returns true when the page is clean; returns false when the bounded
   * deadline passes while overlays are still painted or the page is
   * unresponsive, and reports that deadline with console.warn instead of
   * silently treating it as clean.
   */
  private async waitForLoadingCleared(timeoutMs = this.loadingClearWaitMs * 2): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const loadingCount = await bounded(
        this.activePage.evaluate((loadingSelectors) => {
          let count = 0;
          for (const element of document.querySelectorAll<HTMLElement>(loadingSelectors)) {
            if (element.getClientRects().length > 0) count += 1;
          }
          return count;
        }, this.loadingSelectors),
        1_500,
        "Page became unresponsive while waiting for loading to clear",
      ).catch(() => -1);
      if (loadingCount === 0) return true;
      // An evaluate failure must never be read as "no loading": keep polling
      // and report an unresponsive deadline below instead of passing silently.
      if (loadingCount < 0) {
        console.warn("[collect-i18n] page did not respond while waiting for loading overlays to clear");
      }
      await new Promise((done) => setTimeout(done, 150));
    }
    console.warn("[collect-i18n] loading overlay did not clear within the bounded wait");
    return false;
  }

  /**
   * True when the target rectangle is currently covered by a loading overlay:
   * the F3 any-hit rule marks it blocked when any of the sampled points
   * (center plus the four corners) resolves to a loading overlay. Used to
   * avoid screenshots that show a spinner instead of the translated UI.
   */
  private async targetBlockedByLoading(rect: RuntimeTargetSnapshot["rect"], loadingKey?: string): Promise<boolean> {
    const sample = await this.sampleTargetAndFrame(rect, loadingKey);
    return sample.targetBlocked;
  }

  /**
   * Full-frame gate + multi-point target sampling in one page evaluation
   * (F2/F3): reports whether any visible loading overlay exists anywhere in the
   * viewport (frame gate) and how many sampled points inside the target
   * rectangle resolve to a loading overlay.
   */
  private async sampleTargetAndFrame(rect: RuntimeTargetSnapshot["rect"], loadingKey?: string): Promise<FrameLoadingSample> {
    const viewport = this.activePage.viewportSize();
    const points = viewport
      ? loadingSamplePoints(rect, viewport)
      : [{ x: Math.max(0, Math.round(rect.x + rect.width / 2)), y: Math.max(0, Math.round(rect.y + rect.height / 2)) }];
    const { loadingSelectorList, loadingSelectors } = this;
    const sample = await bounded(
      this.activePage.evaluate(({ selectorsList, selectorsJoined, points, loadingKey, rect }) => {
        const isLoadingAt = (element: Element | null): boolean => {
          if (!element) return false;
          const hit = element.matches(selectorsJoined)
            ? element
            : element.closest?.(selectorsJoined) ?? null;
          if (hit && loadingKey && (window as RuntimeWindow).__COLLECT_I18N__?.containsTextTarget?.(hit, loadingKey, rect)) return false;
          return Boolean(hit && hit.getClientRects().length > 0);
        };
        let targetBlockedPoints = 0;
        for (const point of points) {
          if (point.x < 0 || point.y < 0 || point.x >= innerWidth || point.y >= innerHeight) continue;
          const top = document.elementFromPoint(point.x, point.y);
          if (isLoadingAt(top)) targetBlockedPoints += 1;
        }
        const overlayRects: LoadingRect[] = [];
        for (const selector of selectorsList) {
          for (const element of document.querySelectorAll<HTMLElement>(selector)) {
            const box = element.getBoundingClientRect();
            const clippedX = Math.max(0, box.x);
            const clippedY = Math.max(0, box.y);
            const clippedWidth = Math.min(innerWidth, box.x + box.width) - clippedX;
            const clippedHeight = Math.min(innerHeight, box.y + box.height) - clippedY;
            if (clippedWidth > 0 && clippedHeight > 0) {
              overlayRects.push({ x: clippedX, y: clippedY, width: clippedWidth, height: clippedHeight,
                spinner: element.matches(".el-icon.is-loading") });
            }
          }
        }
        return {
          targetBlockedPoints,
          targetSampledPoints: points.length,
          frameBlocked: overlayRects.length > 0,
          overlayRects: overlayRects.slice(0, 64),
        };
      }, { selectorsList: loadingSelectorList, selectorsJoined: loadingSelectors, points, loadingKey, rect }),
      2_000,
      "Page became unresponsive while checking for a loading overlay",
    );
    return {
      ...sample,
      targetBlocked: computeTargetBlocked(sample.targetBlockedPoints, sample.targetSampledPoints),
    };
  }

  /**
   * Atomic gate + marker painting (F4): draws the capture marker and samples
   * the frame in the same page evaluation, so the state the screenshot will
   * capture is the state that was gated -- no await can let a loading overlay
   * slip in between the check and the painted frame. The sample runs after a
   * double requestAnimationFrame so it observes the exact frame the screenshot
   * will capture.
   */
  private async drawMarkerAndSample(
    target: LiveTarget,
    marker: CaptureMarkerSpec,
    loadingKey?: string,
  ): Promise<FrameLoadingSample> {
    const { rect } = target;
    const viewport = this.activePage.viewportSize();
    const points = viewport
      ? loadingSamplePoints(rect, viewport)
      : [{ x: Math.max(0, Math.round(rect.x + rect.width / 2)), y: Math.max(0, Math.round(rect.y + rect.height / 2)) }];
    const { loadingSelectorList, loadingSelectors } = this;
    const sample = await bounded(
      this.activePage.evaluate(async ({ selectorsList, selectorsJoined, points, marker, target, loadingKey }) => {
        const runtimeWindow = window as RuntimeWindow;
        const collector = runtimeWindow.__COLLECT_I18N__;
        collector?.setTarget?.(null);
        const markerElement = document.createElement("div");
        markerElement.id = marker.id;
        markerElement.dataset.collectI18nCaptureMarker = "true";
        markerElement.setAttribute("aria-hidden", "true");
        markerElement.style.cssText = marker.style;
        document.documentElement.append(markerElement);
        // A native modal dialog is above every z-index. Use a non-interactive
        // top-layer marker for these pages so the red outline is still visible.
        if (markerElement.showPopover && document.querySelector("dialog:modal, :popover-open")) {
          markerElement.popover = "manual";
          markerElement.style.cssText += ";margin:0;padding:0;background:transparent;right:auto;bottom:auto";
          markerElement.showPopover();
        }
        // The runtime only exposes text-bearing ARIA attributes, never ID
        // references or states. Show that live text on the aria-hidden marker
        // so the control's accessible name and description stay untouched.
        const { attribute } = target;
        if ((attribute === "title" || attribute === "alt" || attribute?.startsWith("aria-")) && target.text.trim()) {
          markerElement.style.overflow = "visible";
          const note = document.createElement("div");
          note.dataset.collectI18nAttribute = attribute;
          note.style.cssText = [
            "all:initial;position:fixed;left:0;top:0;pointer-events:none;box-sizing:border-box",
            "display:flex;align-items:flex-start;gap:9px;width:max-content;max-width:min(460px,100vw - 24px)",
            "padding:9px 12px;border-radius:7px;background:#172033;color:#fff",
            "font:500 16px/24px system-ui,sans-serif;box-shadow:0 3px 12px #0f172a33",
          ].join(";");
          const tag = document.createElement("span");
          tag.style.cssText = [
            "all:initial;pointer-events:none;flex:none;max-width:100%;box-sizing:border-box",
            "font:600 13px/22px monospace;color:#e2e8f0;background:#334155;border-radius:4px;padding:0 6px;margin-top:1px",
          ].join(";");
          tag.textContent = attribute;
          const value = document.createElement("span");
          value.style.cssText = "all:unset;white-space:pre-wrap;overflow-wrap:anywhere;min-width:0";
          value.dir = "auto";
          value.textContent = target.text;
          note.append(tag, value);
          markerElement.append(note);

          const { x, y, width, height } = target.rect;
          const gap = 12;
          // Keep long ARIA names from squeezing the translation to a column
          // of single characters on narrow viewports.
          if (tag.offsetWidth + 160 > innerWidth - gap * 2) {
            note.style.flexDirection = "column";
            note.style.gap = "4px";
            tag.style.overflowWrap = "anywhere";
          }
          if (note.offsetHeight > innerHeight - gap * 2) note.style.maxWidth = "calc(100vw - 24px)";
          const box = note.getBoundingClientRect();
          const maxX = innerWidth - box.width - gap;
          const maxY = innerHeight - box.height - gap;
          const centerX = Math.max(gap, Math.min(x + (width - box.width) / 2, maxX));
          const centerY = Math.max(gap, Math.min(y + (height - box.height) / 2, maxY));
          const positions = [
            { left: centerX, top: y + height + gap },
            { left: x + width + gap, top: centerY },
            { left: centerX, top: y - gap - box.height },
            { left: x - gap - box.width, top: centerY },
          ].filter(p => p.left >= gap && p.left <= maxX && p.top >= gap && p.top <= maxY);
          // Probe a bounded grid under the pointer-transparent annotation.
          // Prefer empty space without walking the application's entire DOM.
          const empty = new Set<Element>();
          const rows = Math.min(4, Math.ceil(box.height / 18));
          const cols = Math.min(20, Math.ceil(box.width / 24));
          const clear = positions.find(({ left, top }) => {
            for (let row = 0; row <= rows; row++) {
              const py = top + 1 + (box.height - 2) * row / rows;
              for (let col = 0; col <= cols; col++) {
                const px = left + 1 + (box.width - 2) * col / cols;
                const el = document.elementFromPoint(px, py);
                if (!el || empty.has(el)) continue;
                if (el.closest('button,input,select,textarea,a,img,svg,canvas,[role="button"]')) return false;
                for (const node of el.childNodes) {
                  if (node.nodeType === Node.TEXT_NODE && node.textContent?.trim()) return false;
                }
                empty.add(el);
              }
            }
            return true;
          });
          const position = clear ?? positions[0] ?? { left: centerX, top: Math.max(gap, maxY) };
          note.style.left = `${position.left}px`;
          note.style.top = `${position.top}px`;
        }
        // F4: double requestAnimationFrame -- after the marker is painted and
        // any in-flight layout work settles, the gate below observes the same
        // frame the screenshot will capture.
        await new Promise<void>((resolveFrame) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolveFrame()));
        });
        const live = (collector?.targets?.(target.key, true) ?? []).some(candidate => {
          const box = candidate.rect;
          return candidate.key === target.key && candidate.kind === "marker" && candidate.visible === true && box &&
            (!target.markerId || candidate.markerId === target.markerId) &&
            candidate.attribute === target.attribute && candidate.text === target.text &&
            Math.abs(box.x - target.rect.x) <= 1 && Math.abs(box.y - target.rect.y) <= 1 &&
            Math.abs(box.width - target.rect.width) <= 1 && Math.abs(box.height - target.rect.height) <= 1;
        });
        if (!live || location.href !== target.route) throw new Error("Live key marker changed before capture");
        const isLoadingAt = (element: Element | null): boolean => {
          if (!element) return false;
          const hit = element.matches(selectorsJoined)
            ? element
            : element.closest?.(selectorsJoined) ?? null;
          if (hit && loadingKey && collector?.containsTextTarget?.(hit, loadingKey, target.rect)) return false;
          return Boolean(hit && hit.getClientRects().length > 0);
        };
        let targetBlockedPoints = 0;
        for (const point of points) {
          if (point.x < 0 || point.y < 0 || point.x >= innerWidth || point.y >= innerHeight) continue;
          const top = document.elementFromPoint(point.x, point.y);
          if (isLoadingAt(top)) targetBlockedPoints += 1;
        }
        const overlayRects: LoadingRect[] = [];
        for (const selector of selectorsList) {
          for (const element of document.querySelectorAll<HTMLElement>(selector)) {
            const box = element.getBoundingClientRect();
            const clippedX = Math.max(0, box.x);
            const clippedY = Math.max(0, box.y);
            const clippedWidth = Math.min(innerWidth, box.x + box.width) - clippedX;
            const clippedHeight = Math.min(innerHeight, box.y + box.height) - clippedY;
            if (clippedWidth > 0 && clippedHeight > 0) {
              overlayRects.push({ x: clippedX, y: clippedY, width: clippedWidth, height: clippedHeight,
                spinner: element.matches(".el-icon.is-loading") });
            }
          }
        }
        return {
          targetBlockedPoints,
          targetSampledPoints: points.length,
          frameBlocked: overlayRects.length > 0,
          overlayRects: overlayRects.slice(0, 64),
        };
      }, { selectorsList: loadingSelectorList, selectorsJoined: loadingSelectors, points, marker, target, loadingKey }),
      3_000,
      "Page became unresponsive while highlighting the capture marker",
    );
    return {
      ...sample,
      targetBlocked: computeTargetBlocked(sample.targetBlockedPoints, sample.targetSampledPoints),
    };
  }

  async inspectRuntime(limit = 200, settle = true): Promise<RuntimeInspection> {
    // A lazy route chunk or a late Teleport can keep the page navigating while
    // the service asks for a snapshot. Wait for the navigation to settle first
    // so the snapshot is not aborted by the evaluation timeout.
    if (settle) await this.settleNavigation();
    return bounded(this.activePage.evaluate((maximum) => {
      const runtimeWindow = window as RuntimeWindow & { __COLLECT_I18N_PENDING__?: unknown[] };
      const collector = runtimeWindow.__COLLECT_I18N__;
      const snapshots = collector?.getSnapshot?.().slice(0, maximum).map((item) => ({
        key: item.key,
        kind: item.kind,
        connected: "connected" in item ? Boolean(item.connected) : undefined,
        visible: item.visible,
        anchorType: "anchorType" in item ? String(item.anchorType) : undefined,
        text: item.text,
        rect: item.rect ? { x: item.rect.x, y: item.rect.y, width: item.rect.width, height: item.rect.height } : undefined,
      })) ?? [];
      return {
        url: location.href,
        collectorInstalled: Boolean(collector),
        locales: runtimeWindow.__COLLECT_I18N_KEYS__?.locales?.(),
        markedElements: 0,
        pendingDescriptors: 0,
        snapshots,
      };
    }, Math.max(1, Math.min(limit, 2_000))), 8_000, "Runtime inspection timed out while the page was navigating");
  }

  async inspectRuntimeSettled(
    limit = 2_000,
    timeoutMs = 5_000,
    quietMs = 900,
  ): Promise<RuntimeInspection> {
    const deadline = Date.now() + Math.max(quietMs, timeoutMs);
    let latest = await this.inspectRuntime(limit);
    let previousSignature = "";
    let stableSince = Date.now();

    while (Date.now() < deadline) {
      const signature = latest.snapshots
        .filter((snapshot) =>
          snapshot.key &&
          snapshot.connected !== false &&
          Boolean(snapshot.rect && snapshot.rect.width > 0 && snapshot.rect.height > 0),
        )
        .map((snapshot) =>
         `${snapshot.key}:${snapshot.visible ? 1 : 0}`,
        )
        .sort()
        .join("|");

      if (signature && signature === previousSignature) {
        if (Date.now() - stableSince >= quietMs) return latest;
      } else {
        previousSignature = signature;
        stableSince = Date.now();
      }

      await this.activePage.waitForTimeout(100);
      latest = await this.inspectRuntime(limit);
    }

    return latest;
  }

  async waitForKey(
    key: string,
    timeoutMs = 60_000,
    page: Page = this.activePage,
    allowFocus = true,
  ): Promise<RuntimeTargetSnapshot> {
    const startedAt = Date.now()
    let first = true
    let lastUrl = ''
    while (Date.now() - startedAt < timeoutMs) {
      this.assertSameOrigin(page)
      const currentUrl = page.url()
      if (currentUrl !== lastUrl) first = true
      const evaluation = page.evaluate(({ targetKey, initialize, allowFocus }) => {
        const collector = (window as RuntimeWindow).__COLLECT_I18N__
        const intersectsViewport = (rect: { x: number; y: number; width: number; height: number }) =>
          rect.width > 0 && rect.height > 0 && rect.x < innerWidth && rect.y < innerHeight &&
          rect.x + rect.width > 0 && rect.y + rect.height > 0
        const visible = () => collector?.targets?.(targetKey, true)?.find(item =>
          item.key === targetKey && item.kind === "marker" && item.visible === true && item.rect && intersectsViewport(item.rect))
        let candidate = visible()
        if (!candidate && initialize) {
          collector?.rescan?.(document)
          candidate = visible()
        }
        // Scrolling an already visible trigger can close hover-only UI or
        // displace the dialog an operator just opened in manual mode.
        if (!candidate && initialize && allowFocus && collector?.focus) {
          collector.focus(targetKey)
          candidate = visible()
        }
        if (candidate?.rect) {
          return {
            key: candidate.key ?? targetKey,
            binding: candidate.kind,
            ...(candidate.markerId ? { markerId: candidate.markerId } : {}),
            ...(candidate.attribute ? { attribute: candidate.attribute } : {}),
            text: candidate.text ?? '',
            route: location.href,
            rect: { x: candidate.rect.x, y: candidate.rect.y, width: candidate.rect.width, height: candidate.rect.height },
          }
        }
        return undefined
      }, { targetKey: key, initialize: first, allowFocus })
      let snapshot: RuntimeTargetSnapshot | undefined
      try {
        snapshot = await bounded(evaluation, 2_000, `Page became unresponsive while locating i18n key: ${key}`)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        if (/execution context|context.*destroyed|navigation|most likely because of a navigation/i.test(message)) {
          first = true
          await new Promise((done) => setTimeout(done, 125))
          continue
        }
        throw error
      }
      if (snapshot) return snapshot
      first = false
      lastUrl = currentUrl
      // A short first polling window catches transient toasts and lazy
      // loading text before returning to the lower-frequency long wait.
      await new Promise((done) => setTimeout(done, Date.now() - startedAt < 500 ? 30 : 125))
    }
    throw new CollectorError('key_not_found', `Timed out waiting for i18n key: ${key}`, { key })
  }

  async captureVisibleTargets(
    keys: readonly string[],
    page: Page = this.activePage,
    rescan = true,
  ): Promise<LiveTarget[]> {
    this.assertSameOrigin(page)
    const targetKeys = [...new Set(keys)].slice(0, 500)
    if (!targetKeys.length) return []
    const evaluation = page.evaluate(({ targetKeys, rescan }) => {
      const collector = (window as RuntimeWindow).__COLLECT_I18N__
      if (rescan) collector?.rescan?.(document)
      const inViewport = (rect: { x: number; y: number; width: number; height: number }) =>
        rect.width > 0 && rect.height > 0 && rect.x < innerWidth && rect.y < innerHeight &&
        rect.x + rect.width > 0 && rect.y + rect.height > 0
      const result: LiveTarget[] = []
      for (const key of targetKeys) {
        const candidate = (collector?.targets?.(key, true) ?? []).find(item =>
          item.key === key && item.kind === "marker" && item.rect && item.visible === true && inViewport(item.rect))
        if (!candidate?.rect) continue
        result.push({
          key,
          binding: candidate.kind,
          ...(candidate.markerId ? { markerId: candidate.markerId } : {}),
          ...(candidate.attribute ? { attribute: candidate.attribute } : {}),
          text: candidate.text ?? '',
          route: location.href,
          rect: { x: candidate.rect.x, y: candidate.rect.y, width: candidate.rect.width, height: candidate.rect.height },
        })
      }
      return result
    }, { targetKeys, rescan })
    return bounded(evaluation, 4_000, 'Page became unresponsive while locating i18n keys in batch')
  }

  /** Capture by key only: caller-provided rectangles/text are never evidence. */
  async capture(
    target: Pick<RuntimeTargetSnapshot, "key">,
    source: CollectedEvidence["source"] = "deterministic",
    plan?: ParsedTriggerPlan,
  ): Promise<CollectedEvidence> {
    this.assertNoBlockedWrite();
    if (!this.scenario.ready) throw this.mockFailure();
    return this.saveFrame(await this.renderFrame(await this.liveTarget(target.key), source, plan));
  }

  async captureDeterministic(key: string): Promise<CollectedEvidence> {
    const target = await this.waitForKey(key);
    return this.capture(target, "deterministic");
  }

  /** Snapshot the visible pool once; revalidate every key at screenshot time. */
  async captureBatch(
    keys: readonly string[],
    source: CollectedEvidence["source"] = "deterministic",
    finishBy = Infinity,
  ): Promise<Array<{ key: string; evidence: CollectedEvidence }>> {
    const targets = await this.captureVisibleTargets([...new Set(keys)].slice(0, 250));
    const results: Array<{ key: string; evidence: CollectedEvidence }> = [];
    for (const target of targets) {
      if (Date.now() >= finishBy) break;
      try {
        results.push({ key: target.key, evidence: await this.capture(target, source) });
      } catch {
        // Transient keys may disappear between individual screenshots.
      }
    }
    return results;
  }

  private async liveTarget(key: string, expected?: LiveTarget): Promise<LiveTarget> {
    // Once located, targets() flushes the mutation observer and reads live
    // geometry, form values and text. Avoid walking the full DOM again at
    // every paint gate. Keep the full scan for discovery and older runtimes.
    const [target] = await this.captureVisibleTargets([key], this.activePage, !expected?.markerId);
    if (!target) {
      throw new CollectorError("key_not_found", `No visible live marker for i18n key: ${key}`, { key });
    }
    if (expected && (target.attribute !== expected.attribute || target.text !== expected.text ||
        (expected.markerId && target.markerId !== expected.markerId))) {
      throw new CollectorError("target_changed", `Live marker or text changed while capturing i18n key: ${key}`, { key });
    }
    if (expected && (target.route !== expected.route || !sameRectIn(target.rect, [expected.rect]))) {
      throw new CollectorError("target_changed", `Live marker moved while capturing i18n key: ${key}`, { key });
    }
    return target;
  }

  async captureDeterministicBatch(
    keys: readonly string[],
  ): Promise<Array<{ key: string; evidence?: CollectedEvidence; rejected?: string }>> {
    const targetKeys = [...new Set(keys)].slice(0, 250);
    if (targetKeys.length === 0) return [];
    // captureVisibleTargets already rescans for freshly mounted virtual rows.
    const initial = await this.captureVisibleTargets(targetKeys);
    if (initial.length === 0) return [];
    await this.waitForLoadingCleared();
    await this.activePage.waitForTimeout(100);
    const settledByKey = new Map(
      (await this.captureVisibleTargets(initial.map((target) => target.key)))
        .map((target) => [target.key, target] as const),
    );
    const results: Array<{ key: string; evidence?: CollectedEvidence; rejected?: string }> = [];
    for (const target of initial) {
      const latest = settledByKey.get(target.key) ?? target;
      try {
        const evidence = await this.capture(
          latest,
          "deterministic",
          undefined,
        );
        results.push({ key: latest.key, evidence });
      } catch (error) {
        results.push({
          key: latest.key,
          rejected: error instanceof CollectorError ? `[${error.code}] ${error.message}`
            : error instanceof Error ? error.message : String(error),
        });
      }
    }
    return results;
  }

  /**
   * Deterministic widget sweep step (R7): clicks bounded, client-side-only
   * widgets that more translated content mounted — collapsed tree
   * expand icons and pagination "next" buttons. Never touches forms or
   * action buttons, so the sweep cannot mutate project data. The caller
   * re-inspects and batch-captures between rounds; the returned outcome
   * tells it whether another round can surface anything new.
   * Selectors default to Element Plus structure hints but are fully
   * overridable per project (and the sweep can be disabled), so no
   * component library is baked into the engine.
   */
  async widgetSweepForCapture(
    maxClicks: number,
    sweep: SweepSelectors = {},
  ): Promise<"advanced" | "exhausted"> {
    this.assertSameOrigin();
    const cfg = resolveSweepSelectors(sweep);
    const outcome = await bounded(
      this.activePage.evaluate(({ budget, cfg: c }) => {
        const visible = (el: Element): el is HTMLElement =>
          el instanceof HTMLElement && el.offsetParent !== null;
        // A panel opened by the previous round would block interactions with
        // the widgets under it: close it before advancing.
        for (const panel of document.querySelectorAll<HTMLElement>(
          c.closePopper,
        )) {
          if (visible(panel)) {
            document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
            document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
            break;
          }
        }
        let clicks = 0;
        // 1) Collapsed Element Plus tree nodes: expanding is pure client
        // state and reveals child node labels.
        for (const icon of document.querySelectorAll<HTMLElement>(c.treeExpand)) {
          if (clicks >= budget) return "advanced";
          if (!visible(icon) || icon.getAttribute("aria-expanded") === "true") continue;
          icon.click();
          clicks += 1;
        }
        // 2) One pagination step per round: linear forward walk of paginated
        // tables. Disabled/absent buttons end the walk.
        for (const next of document.querySelectorAll<HTMLElement>(
          c.paginationNext,
        )) {
          if (clicks >= budget) return "advanced";
          if (!visible(next) || next.hasAttribute("disabled") || next.getAttribute("aria-disabled") === "true") continue;
          next.click();
          clicks += 1;
          break;
        }
        // 3) One deep widget per round: cascader/select/date pickers keep
        // their option texts in teleported panels that only mount while the
        // widget is open. Mark swept widgets so later rounds advance.
        for (const trigger of document.querySelectorAll<HTMLElement>(
          c.deepWidget,
        )) {
          if (!visible(trigger)) continue;
          if (trigger.dataset.collectI18nSwept) continue;
          trigger.dataset.collectI18nSwept = "1";
          trigger.click();
          clicks += 1;
          break;
        }
        return clicks > 0 ? "advanced" : "exhausted";
      }, { budget: maxClicks, cfg }),
      5_000,
      "Page became unresponsive during the widget sweep",
    );
    await this.waitForLoadingCleared();
    await this.activePage.waitForTimeout(150);
    return outcome;
  }

  /** Explore one control in the current foreground layer. A layer stays
   * open across rounds until its safe controls have been exhausted. */
  async interactionSweepStep(unsafeButtonPattern?: string, onTransient?: () => Promise<void>): Promise<boolean> {
    const config = this.options.sweep;
    if (config?.enabled === false || config?.interactionEnabled === false) return false;
    this.assertSameOrigin();
    const id = randomUUID();
    const page = this.activePage;
    const action = await bounded(nextInteraction(page, id, {
      ...config, unsafeButtonPattern: unsafeButtonPattern ?? config?.unsafeButtonPattern,
    }), 2_000, "Page became unresponsive during the interaction sweep");
    if (!action) return false;
    // A later routed plan must not inherit a different tab, a panned
    // viewport, or the open overlay from automatic exploration.
    this.refreshOnNextOpen = true;
    this.assertSameOrigin();
    const target = page.locator(`[data-ci18n-ix-swept="${id}"]`);
    let checkingFrame = false;
    const inspectNow = async () => {
      checkingFrame = true;
      if (!onTransient) return;
      // Sample before the normal navigation/quiet window: a toast or
      // tooltip may have disappeared by the time that window closes.
      await page.waitForTimeout(50);
      this.assertSameOrigin(page);
      await onTransient();
    };
    try {
      switch (action.action) {
        case "back":
          await page.mouse.move(0, 0);
          await page.keyboard.press("Escape");
          break;
        case "hover": await target.hover({ timeout: 1_500 }); break;
        case "click": await target.click({ timeout: 1_500 }); break;
        case "pan":
          await performGesture(page, {
            type: "drag", locator: { kind: "css", value: `[data-ci18n-ix-swept="${id}"]` },
            from: action.from, to: action.to, steps: 12,
          }, () => target, 1_500, inspectNow);
          break;
      }
      if (action.action === "click" || action.action === "hover") await inspectNow();
    } catch (error) {
      // A transient layer may cover the control. Never force pointer events.
      if (checkingFrame || isBrowserGoneError(error) || !(error instanceof Error) ||
          (error.name !== "TimeoutError" && action.action !== "pan")) throw error;
    }
    this.assertSameOrigin();
    return true;
  }

  /** Close transient overlays (dialogs, popups) opened by the sweep. */
  async dismissOverlays(): Promise<void> {
    await this.activePage.mouse.move(0, 0).catch(() => undefined);
    await this.activePage.keyboard.press("Escape").catch(() => undefined);
    await this.activePage.evaluate(() => {
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    }).catch(() => undefined);
  }

  /**
   * Deterministic scroll step for a visited route (R3): intermediate steps
   * push the viewport down by about 80% of its height and the final step
   * jumps to the bottom, bringing lazily rendered and virtualized rows into
   * view so the follow-up inspection can batch-capture them. Bounded by
   * design; the caller decides the step count and re-inspects after each.
   */
  async scrollForCapture(step: number, totalSteps: number): Promise<void> {
    this.assertSameOrigin();
    await bounded(
      this.activePage.evaluate(({ toBottom }) => {
        const winSurplus = (document.documentElement.scrollHeight || 0) - window.innerHeight;
        if (winSurplus > 10) {
          if (toBottom) {
            window.scrollTo(0, document.documentElement.scrollHeight || document.body.scrollHeight);
          } else {
            window.scrollBy(0, Math.max(1, Math.round(window.innerHeight * 0.8)));
          }
        }
        // Virtualized tables/lists and custom scroll panels scroll their own
        // overflow container, not the window: scroll the largest few so rows
        // beyond the initial viewport mount during the deterministic pass.
        const containers = Array.from(document.querySelectorAll<HTMLElement>("*"))
          .filter((el) => {
            if (el === document.body || el === document.documentElement) return false;
            const overflowY = el instanceof HTMLElement ? getComputedStyle(el).overflowY : "";
            if (!/(auto|scroll)/.test(overflowY)) return false;
            return (el.scrollHeight || 0) - (el.clientHeight || 0) > 10;
          })
          .sort((left, right) =>
            (right.scrollHeight - right.clientHeight) - (left.scrollHeight - left.clientHeight))
          .slice(0, 3);
        for (const el of containers) {
          if (toBottom) {
            el.scrollTop = el.scrollHeight;
          } else {
            el.scrollTop += Math.max(1, Math.round(el.clientHeight * 0.8));
          }
        }
      }, { toBottom: step >= totalSteps }),
      2_000,
      "Page became unresponsive while scrolling for capture",
    );
    await this.activePage.waitForTimeout(100);
  }

  private async renderFrame(
    target: LiveTarget,
    source: CollectedEvidence["source"],
    plan?: ParsedTriggerPlan,
    duringRequest = false,
  ): Promise<VerifiedFrame> {
    // A toast may slide in, then move again as an older toast closes.
    // Only retry the frame, never the action that opened it. Stable targets
    // and short-lived states take the original fast path without a delay.
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.renderFrameOnce(target, source, plan, duringRequest);
      } catch (error) {
        if (attempt >= 2 || !target.markerId || collectorErrorCode(error) !== "target_changed") throw error;
        const rect = await this.settledMarkerRect(target);
        if (!rect) throw error;
        target = { ...target, rect };
      }
    }
  }

  private async settledMarkerRect(target: LiveTarget) {
    const page = this.activePage;
    this.assertSameOrigin(page);
    return bounded(page.evaluate(async expected => {
      const runtime = (window as RuntimeWindow).__COLLECT_I18N__;
      const deadline = performance.now() + 900;
      let previous: RuntimeTargetSnapshot["rect"] | undefined;
      let since = performance.now();
      while (performance.now() < deadline) {
        if (location.href !== expected.route) return;
        const candidate = runtime?.targets?.(expected.key, true)?.find(item => item.markerId === expected.markerId);
        const rect = candidate?.rect;
        if (!candidate?.visible || candidate.kind !== "marker" || candidate.key !== expected.key ||
            candidate.text !== expected.text || candidate.attribute !== expected.attribute || !rect ||
            rect.width <= 0 || rect.height <= 0 || rect.x >= innerWidth || rect.y >= innerHeight ||
            rect.x + rect.width <= 0 || rect.y + rect.height <= 0) return;
        if (!previous || Math.abs(rect.x - previous.x) > 0.25 || Math.abs(rect.y - previous.y) > 0.25 ||
            Math.abs(rect.width - previous.width) > 0.25 || Math.abs(rect.height - previous.height) > 0.25) {
          previous = rect;
          since = performance.now();
        } else if (performance.now() - since >= 50) return rect;
        await new Promise<void>(done => requestAnimationFrame(() => done()));
      }
    }, target), 1_200, "等待截图目标位置稳定超时");
  }

  private async renderFrameOnce(
    resolvedTarget: LiveTarget,
    source: CollectedEvidence["source"],
    plan?: ParsedTriggerPlan,
    duringRequest = false,
  ): Promise<VerifiedFrame> {
    const page = this.activePage;
    const viewport = page.viewportSize();
    const { rect } = resolvedTarget;
    const inViewport = Boolean(
      viewport && rect.width > 0 && rect.height > 0 && rect.x < viewport.width && rect.y < viewport.height &&
      rect.x + rect.width > 0 && rect.y + rect.height > 0,
    );
    if (!viewport || !inViewport) {
      throw new CollectorError(
        "target_out_of_viewport",
        "Target key does not intersect the capture viewport",
        { key: resolvedTarget.key, rect },
      );
    }
    // Never persist a spinner screenshot as evidence: wait a bounded window for
    // a covering overlay to clear, then skip the key entirely if it is still
    // loading so the task can be retried or handed to manual.
    const loadingKey = duringRequest && !resolvedTarget.attribute ? resolvedTarget.key : undefined;
    const loadingDeadline = Date.now() + (duringRequest ? 0 : this.loadingClearWaitMs);
    while (Date.now() < loadingDeadline) {
      if (!(await this.targetBlockedByLoading(rect))) break;
      await page.waitForTimeout(150);
    }
    if (await this.targetBlockedByLoading(rect, loadingKey)) {
      throw new CollectorError(
        "loading_overlay_timeout",
        `Loading overlay still covers target ${resolvedTarget.key}; skipping to avoid a spinner screenshot`,
        { key: resolvedTarget.key },
      );
    }

    const removeMarker = async (id: string): Promise<void> => {
      await bounded(
        page.evaluate((markerId) => document.getElementById(markerId)?.remove(), id),
        2_000,
        "Timed out removing the screenshot marker",
      ).catch(() => undefined);
    };

    // Up to two attempts: the first captures, the post-capture frame check
    // (F4) validates that no loading overlay appeared mid-capture; a detected
    // race discards the evidence and retries once before giving up.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const marker = captureMarkerSpec(rect);
      let gate: FrameLoadingSample;
      let screenshot: Buffer;
      try {
        await this.liveTarget(resolvedTarget.key, resolvedTarget);
        gate = await this.drawMarkerAndSample(resolvedTarget, marker, loadingKey);
        if (gate.targetBlocked) {
          throw new CollectorError(
            "loading_overlay_persists",
            `Loading overlay still covers target ${resolvedTarget.key} at paint time; skipping to avoid a spinner screenshot`,
            { key: resolvedTarget.key },
          );
        }
        // drawMarkerAndSample has already crossed two animation frames.
        // Start verification now so brief states can survive the screenshot.
        await this.verifyCaptureFrame(resolvedTarget);
        // Always capture the viewport for context, including tiny icons in
        // dialogs. A loading indicator elsewhere must never trigger a crop.
        // Keep bytes in memory until validated. A late Playwright completion
        // after our deadline thus cannot leave a stale screenshot on disk.
        const timeout = Math.min(this.options.defaultTimeoutMs ?? 15_000, 30_000);
        screenshot = await bounded(
          page.screenshot({ fullPage: false, type: "png", timeout }),
          timeout + 250,
          `Timed out capturing screenshot for i18n key: ${resolvedTarget.key}`,
        );
      } catch (error) {
        if (error instanceof CollectorError) throw error;
        throw new CollectorError(
          error instanceof Error && error.message.includes("Live key marker changed before capture") ? "target_changed" : "capture_timeout",
          error instanceof Error ? error.message : String(error),
          { key: resolvedTarget.key },
        );
      } finally {
        await removeMarker(marker.id);
      }

      await this.verifyCaptureFrame(resolvedTarget);
      const after = await this.sampleTargetAndFrame(rect, loadingKey);
      // Retry once if the target was covered or a new overlay appeared while
      // the screenshot was in flight. Stable unrelated loaders are allowed.
      if (after.targetBlocked || after.overlayRects.some(overlay => !sameOverlayIn(overlay, gate.overlayRects, rect))) continue;

      const screenshotSha256 = createHash("sha256").update(screenshot).digest("hex");
      const screenshotPath = resolve(
        this.options.artifactDir,
        `${safeFilePart(resolvedTarget.key)}-${screenshotSha256}.png`,
      );
      const { markerId: _markerId, ...snapshot } = resolvedTarget;
      return {
        screenshot,
        evidence: { ...snapshot, screenshotPath, screenshotSha256, capturedAt: new Date().toISOString(), source, plan },
      };
    }
    throw new CollectorError(
      "loading_overlay_race",
      `Frame changed while capturing ${resolvedTarget.key}; evidence was discarded to avoid a spinner screenshot`,
      { key: resolvedTarget.key },
    );
  }

  private async saveFrame({ evidence, screenshot }: VerifiedFrame): Promise<CollectedEvidence> {
    this.assertNoBlockedWrite();
    const temporaryPath = resolve(this.options.artifactDir, `${randomUUID()}.tmp.png`);
    try {
      await writeFile(temporaryPath, screenshot, { flag: "wx" });
      await rename(temporaryPath, evidence.screenshotPath);
    } catch (error) {
      await rm(temporaryPath, { force: true }).catch(() => undefined);
      // On Windows a concurrent identical capture may already occupy the
      // content-addressed path. Only accept it if its bytes also match.
      const existing = await readFile(evidence.screenshotPath).catch(() => undefined);
      if (!existing?.equals(screenshot)) throw error;
    }
    const hits = this.scenario.hits();
    if (hits.length) evidence.mockHits = hits;
    if (this.scenario.stageId) evidence.stageId = this.scenario.stageId;
    return evidence;
  }

  async listenAndCapture(key: string, timeoutMs = 30 * 60_000): Promise<CollectedEvidence> {
    const target = await this.waitForKey(key, timeoutMs);
    return this.capture(target, "manual");
  }
}
