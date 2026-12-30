import type { Page } from "playwright-core";
import { bounded } from "./timeout.js";

/** For a known, local UI delay only. Do not pause the browser clock: doing
 * so can stall rendering, Playwright and the next plan in the same tab. */
export async function extendNextTimer(page: Page, fromMs: number, toMs: number) {
  const release = await page.evaluateHandle(({ fromMs, toMs }) => {
    const view: Window = window;
    const original = view.setTimeout;
    let matched = false;
    let active = true;
    const restore = () => {
      active = false;
      if (view.setTimeout === intercept) view.setTimeout = original;
      return matched;
    };
    const intercept: Window["setTimeout"] = (handler, delay, ...args) => {
      if (active && typeof handler === "function" && delay === fromMs) {
        matched = true;
        restore();
        return original.call(view, handler, toMs, ...args);
      }
      return original.call(view, handler, delay, ...args);
    };
    view.setTimeout = intercept;
    return restore;
  }, { fromMs, toMs });
  return async () => {
    try {
      return await bounded(release.evaluate(restore => restore()), 2_000, "还原页面计时器超时");
    } catch (error) {
      // Never reuse a document if cleanup could not be confirmed.
      if (!page.isClosed()) await page.close().catch(() => undefined);
      throw error;
    } finally {
      await release.dispose().catch(() => undefined);
    }
  };
}
