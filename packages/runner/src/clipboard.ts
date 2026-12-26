import type { Locator, Page } from "playwright-core";
import type { ParsedTriggerPlan, PlanLocator } from "./plan.js";
import { bounded } from "./timeout.js";

type Step = ParsedTriggerPlan["steps"][number];
type ClipboardStep = Extract<Step, { type: "setClipboard" | "copy" | "paste" | "waitForClipboard" }>;

export function isClipboardStep(step: Step): step is ClipboardStep {
  return step.type === "setClipboard" || step.type === "copy" || step.type === "paste" || step.type === "waitForClipboard";
}

const unavailable = "无法访问剪贴板，请使用 HTTPS 或 localhost，并检查采集页面的焦点和剪贴板权限";
const waitTimeout = "等待剪贴板文本超时，请检查复制操作和预期内容";
const actionTimeout = "剪贴板操作超时";

// An interrupted write or shortcut must not finish in a subsequent plan.
async function send(page: Page, budget: number, operation: () => Promise<void>) {
  try {
    await bounded(operation(), budget, actionTimeout);
  } catch (error) {
    if (error instanceof Error && error.message === actionTimeout) await page.close().catch(() => undefined);
    throw error;
  }
}

async function write(page: Page, origin: string, text: string, html?: string): Promise<void> {
  const ok = await page.evaluate(async ({ origin, text, html }) => {
    if (location.origin !== origin || !isSecureContext || !navigator.clipboard) return false;
    try {
      if (html === undefined) {
        await navigator.clipboard.writeText(text);
      } else {
        await navigator.clipboard.write([new ClipboardItem({
          "text/plain": new Blob([text], { type: "text/plain" }),
          "text/html": new Blob([html], { type: "text/html" }),
        })]);
      }
      return true;
    } catch { return false; }
  }, { origin, text, html });
  if (!ok) throw new Error(unavailable);
}

// Keep both the read and comparison in Chromium. Do not include either
// string in the result or error, including when the Clipboard API stalls.
async function waitForText(page: Page, origin: string, expected: string | undefined, remaining: () => number) {
  for (;;) {
    const budget = remaining();
    const matches = await bounded(page.evaluate(async ({ origin, expected }) => {
      if (location.origin !== origin || !isSecureContext || !navigator.clipboard) return null;
      try {
        const raw = await navigator.clipboard.readText();
        // A copied t() result can still contain validated provenance markers.
        // Compare the visible string without rewriting native clipboard formats.
        const scanner = (window as Window & { __COLLECT_I18N__?: { stripKeyMarkers?(s: string): string } }).__COLLECT_I18N__;
        const text = scanner?.stripKeyMarkers?.(raw) ?? raw;
        return expected === undefined ? text.length > 0 : text === expected;
      } catch { return null; }
    }, { origin, expected }), budget, waitTimeout);
    if (matches === null) throw new Error(unavailable);
    if (matches) return;
    await page.waitForTimeout(Math.min(50, remaining()));
  }
}

class TargetError extends Error {}

async function prepareTarget(scope: Locator, select: boolean, remaining: () => number) {
  await scope.waitFor({ state: "visible", timeout: remaining() });
  // Prefer a focusable canvas/editor over any hidden input it may contain.
  let control = scope;
  if (!await scope.evaluate(el => el.matches("input,textarea,select,button,a[href],[tabindex],[contenteditable]"),
    undefined, { timeout: remaining() })) {
    const inner = scope.locator("input:visible, textarea:visible, [contenteditable=true]:visible");
    if (await inner.count()) control = inner;
  }
  if (select) {
    await control.selectText({ timeout: remaining() });
    const selected = await control.evaluate(el => {
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
        return el.matches(":focus:enabled") && el.type !== "password"
          && el.selectionStart !== null && el.selectionEnd !== null && el.selectionEnd > el.selectionStart;
      }
      const selection = window.getSelection();
      return selection && !selection.isCollapsed && el.contains(selection.anchorNode)
        && el.contains(selection.focusNode) && selection.toString().length > 0;
    }, undefined, { timeout: remaining() });
    if (!selected) throw new TargetError("复制目标没有可复制的选区，请检查目标或使用 selectAll: false 触发自定义复制");
  } else {
    await control.focus({ timeout: remaining() });
    if (!await control.evaluate(el => el.matches(":focus"), undefined, { timeout: remaining() })) {
      throw new TargetError("目标未获得焦点，请选择可聚焦的控件，或先点击画布再省略 locator");
    }
  }
}

export class PlanClipboard {
  private blank?: Page;
  private initialized = false;

  constructor(private readonly page: Page, private readonly origin: string) {}

  async begin(): Promise<void> {
    // Never run cleanup in a potentially redirected, closed or stalled app.
    // This document is fulfilled locally and can also seed before the first goto.
    const blank = await this.page.context().newPage();
    if (this.page.isClosed()) {
      await blank.close();
      throw new Error(unavailable);
    }
    this.blank = blank;
    await blank.route("**/*", route => route.fulfill({ contentType: "text/html", body: "<!doctype html>" }));
    await blank.goto(this.origin + "/__collect_i18n_clipboard__", { waitUntil: "domcontentloaded", timeout: 3_000 });
    await blank.bringToFront();
    await write(blank, this.origin, "");
    if (this.page.isClosed()) throw new Error(unavailable);
    this.initialized = true;
    await this.page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: this.origin });
    await this.page.bringToFront();
  }

  async end(): Promise<void> {
    try {
      if (this.initialized) {
        // BrowserCollector owns this context and its permission overrides.
        await this.page.context().clearPermissions();
        await this.blank!.bringToFront();
        await write(this.blank!, this.origin, "");
      }
    } finally {
      await this.blank?.close().catch(() => undefined);
      if (!this.page.isClosed()) await this.page.bringToFront();
    }
  }

  async perform(step: ClipboardStep, timeout: number, locate: (spec: PlanLocator) => Locator): Promise<void> {
    const deadline = Date.now() + timeout;
    const timeoutMessage = step.type === "waitForClipboard" ? waitTimeout : actionTimeout;
    const remaining = () => {
      const budget = deadline - Date.now();
      if (budget <= 0) throw new Error(timeoutMessage);
      return budget;
    };
    const page = this.page.url() === "about:blank" && (step.type === "setClipboard" || step.type === "waitForClipboard")
      ? this.blank! : this.page;
    await bounded(page.bringToFront(), timeout, timeoutMessage);
    if (step.type === "waitForClipboard") {
      await waitForText(page, this.origin, step.text, remaining);
      if (page !== this.page) await this.page.bringToFront();
      return;
    }
    if (step.type !== "copy" && step.text !== undefined) {
      const { text, html } = step;
      await send(page, remaining(), () => write(page, this.origin, text, html));
    }
    if (step.type === "setClipboard") {
      if (page !== this.page) await this.page.bringToFront();
      return;
    }

    if (step.locator) {
      const select = step.type === "copy" && step.selectAll !== false;
      const budget = remaining();
      try {
        await bounded(prepareTarget(locate(step.locator), select, remaining), budget, actionTimeout);
      } catch (error) {
        // Playwright's strict-mode errors contain DOM snippets and input values.
        if (!(error instanceof Error) || error instanceof TargetError || page.isClosed()) throw error;
        if (error.message.includes("strict mode violation")) throw new Error("剪贴板目标匹配多个元素，请缩小定位范围或指定 index");
        if (error.name === "TimeoutError" || error.message === actionTimeout) throw new Error("等待剪贴板目标超时");
        throw new Error("无法定位、聚焦或选中剪贴板目标，请检查 locator");
      }
    }
    // The target can redirect or hand focus to an embedded frame.
    const budget = remaining();
    if (!await bounded(page.evaluate(origin => {
      if (location.origin !== origin) return false;
      let active = document.activeElement;
      while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
      return !active?.matches("iframe,frame,embed,object");
    }, this.origin), budget, actionTimeout)) throw new Error("剪贴板快捷键仅限项目同源的顶层页面");
    await send(page, remaining(), () => page.keyboard.press(step.type === "copy" ? "ControlOrMeta+c" : "ControlOrMeta+v"));
  }
}
