import { randomUUID } from "node:crypto";
import type { Page, Request } from "playwright-core";
import type { PlanScenario, ReservedMock } from "./plan-scenario.js";

interface AdapterRequest {
  url: string;
  method: string;
  contentType?: string;
  data?: string;
}

/** A function-valued Axios adapter can resolve entirely inside the browser.
 * The binding only selects supplied fixtures. It never issues a request or
 * exposes Node APIs. Only the current app's top frame can call it. */
export async function attachAxiosMocks(page: Page, origin: string, scenario: PlanScenario) {
  const pending = new Map<string, ReservedMock>();
  const clear = () => {
    for (const match of pending.values()) match.finish(false);
    pending.clear();
  };
  // A pushState or hash route emits framenavigated but keeps the adapter
  // alive. Discard outstanding tickets only on a new document request.
  const onNavigate = (request: Request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) clear();
  };
  const binding = await page.exposeBinding("__COLLECT_I18N_AXIOS__", async (
    { frame }, action: string, input: AdapterRequest | string, delivered?: boolean,
  ) => {
    if (frame !== page.mainFrame() || URL.parse(frame.url())?.origin !== origin) return "blocked";
    if (action === "finish" && typeof input === "string") {
      const match = pending.get(input);
      if (!match || !pending.delete(input)) return false;
      const accepted = delivered === true && match.active();
      match.finish(accepted);
      return accepted;
    }
    if (action !== "request" || typeof input !== "object" || !input ||
        typeof input.url !== "string" || typeof input.method !== "string" ||
        !/^[A-Z]{1,20}$/.test(input.method) || !/^https?:$/.test(URL.parse(input.url)?.protocol ?? "")) {
      return "blocked";
    }
    const match = scenario.reserve({
      url: () => input.url,
      method: () => input.method,
      postData: () => typeof input.data === "string" ? input.data : null,
      headers: () => ({ "content-type": typeof input.contentType === "string" ? input.contentType : "" }),
    }, "axios");
    if (!match) return "pass";
    if (match === "blocked") return "blocked";

    const ticket = randomUUID();
    pending.set(ticket, match);
    const { rule } = match;
    if (rule.delayMs) await new Promise(done => setTimeout(done, rule.delayMs).unref());
    if (!pending.has(ticket) || !match.active()) {
      pending.delete(ticket);
      match.finish(false);
      return "blocked";
    }
    // Count a response only after the adapter acknowledges receipt. A cancelled
    // request or navigation during the delay must not validate a pending frame.
    return { ticket, status: rule.status, headers: rule.headers, data: rule.body === undefined ? {} : rule.body };
  });
  page.on("request", onNavigate);
  return async () => {
    page.off("request", onNavigate);
    clear();
    // Older user-supplied Playwright builds do not return a disposable.
    if (binding?.dispose) await binding.dispose();
    else if (!page.isClosed()) await page.close();
  };
}
