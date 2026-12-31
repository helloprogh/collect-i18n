import { matchMock, type IncomingRequest } from "./mock-match.js";
import type { MockHit, ParsedTriggerPlan } from "./plan.js";

type Rule = ParsedTriggerPlan["mocks"][number];
export type Stage = Extract<ParsedTriggerPlan["steps"][number], { type: "stage" }>;

export interface MockRequest {
  id: string;
  state: "pending" | "fulfilled" | "failed";
}

interface Entry {
  rule: Rule;
  count: number;
  pending: Set<MockRequest>;
  inspectPending: boolean;
}

interface RequestTrace {
  method: string;
  path: string;
  transport?: "axios";
  stageId?: string;
  matched?: string;
  misses: Array<{ id: string; reason: string }>;
}

export interface ReservedMock {
  rule: Rule;
  inspectPending: boolean;
  active(): boolean;
  finish(served: boolean): void;
}

function diagnosticPath(raw: string): string {
  const path = new URL(raw).pathname.split("/");
  return path.map((part, i) => {
    if (!part) return "";
    if (/token|password|secret|auth|session|signature|invite|credential|key$/i.test(path[i - 1] ?? "")) return ":redacted";
    return /^[a-zA-Z][a-zA-Z0-9._-]{0,39}$/.test(part) && !/[0-9]{5,}|[a-f0-9]{12,}/i.test(part) ? part : ":id";
  }).join("/").slice(0, 160);
}

/** One plan, one set of shared counters. Only reached stages contribute to
 * evidence. Retiring a stage cannot re-arm an already consumed shared rule. */
export class PlanScenario {
  private readonly shared: Entry[];
  private readonly reached: Entry[];
  private local: Entry[] = [];
  active: readonly Entry[];
  stageId?: string;
  readonly completedStages: string[] = [];
  readonly requests: RequestTrace[] = [];
  blockedWrite?: { method: string; path: string };

  constructor(
    rules: Rule[],
    private readonly inspectPending: ReadonlySet<string> = new Set(),
    readonly blockUnmockedWrites = false,
    private readonly traceRequests = false,
  ) {
    this.shared = this.entries(rules);
    this.reached = [...this.shared];
    this.active = this.shared;
  }

  private entries(rules: Rule[]): Entry[] {
    return rules.map(rule => ({ rule, count: 0, pending: new Set(), inspectPending: this.inspectPending.has(rule.id) }));
  }

  enter(stage: Stage): void {
    if (this.stageId) this.completedStages.push(this.stageId);
    this.stageId = stage.id;
    this.local = this.entries(stage.mocks);
    this.reached.push(...this.local);
    this.active = [...this.local, ...this.shared];
  }

  /** Reserve a once response synchronously, even on concurrent requests.
   * Record only path diagnostics. No URL queries, bodies or headers survive. */
  reserve(request: IncomingRequest, transport: "http" | "axios", traceable = true): ReservedMock | "blocked" | undefined {
    const trace: RequestTrace | undefined = this.traceRequests && traceable ? {
      method: request.method(), path: diagnosticPath(request.url()), misses: [], stageId: this.stageId,
      ...(transport === "axios" ? { transport } : {}),
    } : undefined;
    if (trace) {
      if (this.requests.length === 20) this.requests.shift();
      this.requests.push(trace);
    }
    for (const entry of this.active) {
      const { rule } = entry;
      if ((rule.transport ?? "http") !== transport) continue;
      const reason = matchMock(rule, request) ?? (rule.once && (entry.pending.size || entry.count) ? "once" : undefined);
      if (reason) {
        if (trace && reason !== "url" && trace.misses.length < 6) trace.misses.push({ id: rule.id, reason });
        continue;
      }
      if (trace) trace.matched = rule.id;
      const pending: MockRequest = { id: rule.id, state: "pending" };
      entry.pending.add(pending);
      return {
        rule, inspectPending: entry.inspectPending, active: () => this.active.includes(entry),
        finish: served => {
          if (!entry.pending.delete(pending)) return;
          if (served) entry.count++;
          pending.state = served ? "fulfilled" : "failed";
        },
      };
    }
    if (this.blockUnmockedWrites && !["GET", "HEAD", "OPTIONS"].includes(request.method())) {
      this.blockedWrite ??= { method: request.method(), path: diagnosticPath(request.url()) };
      return "blocked";
    }
  }

  /** Only wait for the requests already in flight at the boundary. A
   * polling UI may start another read before the previous one finishes. */
  pendingAtBoundary(): MockRequest[] {
    return this.local.flatMap(entry => [...entry.pending]);
  }

  get missing(): string[] {
    return this.active.filter(entry => !entry.rule.optional && !entry.count).map(entry => entry.rule.id);
  }

  get ready(): boolean {
    return this.active.every(entry => entry.rule.optional || entry.count > 0);
  }

  hits(): MockHit[] {
    return this.reached.map(({ rule, count }) => ({ id: rule.id, count }));
  }
}

/** A fixed DOM-order sample often contains nothing but the application shell.
 * Prefer a related state or sibling of the missing key over global navigation. */
export function relatedKeys(keys: string[], target: string): string[] {
  const parts = target.split(".");
  const scored = keys.map(key => {
    const fields = key.split(".");
    let shared = 0;
    while (shared < parts.length && fields[shared] === parts[shared]) shared++;
    return { key, shared };
  });
  return scored.sort((a, b) => b.shared - a.shared).slice(0, 24).map(item => item.key);
}
