import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { Command } from "commander";
import { parseTriggerPlan, type CollectedEvidence, type MockHit, type ParsedTriggerPlan, type TriggerPlan } from "@collect-i18n/runner";
import { callService, ServicePlanError } from "./service-client.js";
import { preferredAgentRoute, type StateStore, type StoredTask } from "./store.js";

export interface InteractionOptions {
  route?: string;
  actions?: TriggerPlan["steps"];
  planFile?: string;
}

export function withInteractions(command: Command): Command {
  // Commander stores repeatable options by name. Keep a single ordered list
  // so --hover A --click B --hover C replays in the exact user-supplied order.
  for (const type of ["click", "hover"] as const) {
    command.option(`--${type} <selector>`, `${type === "click" ? "点击" : "悬停"} CSS 选择器，可按顺序重复`, (value: string) => {
      const previous = command.getOptionValue("actions") ?? [];
      command.setOptionValue("actions", [...previous, { type, locator: { kind: "css", value } }]);
      return value;
    });
  }
  return command
    .option("--route <path>", "交互前打开的应用路由")
    .option("--plan-file <file>", "指定 TriggerPlan JSON，run 也接受计划数组");
}

export async function interactionPlans(options: InteractionOptions, targetKey?: string, allowMany = false): Promise<ParsedTriggerPlan[]> {
  const { route, actions, planFile } = options;
  if (planFile) {
    if (route || actions) throw new Error("--plan-file 不能与 --route、--click 或 --hover 混用");
    const value = JSON.parse(await readFile(resolve(planFile), "utf8"));
    const plans = (Array.isArray(value) ? value : [value]).map(item => parseTriggerPlan(item));
    if (!plans.length || (!allowMany && plans.length !== 1)) throw new Error("交互计划数量无效");
    if (targetKey && plans.some(plan => plan.targetKey !== targetKey)) throw new Error("交互计划的 targetKey 与指定词条不一致");
    return plans;
  }
  if (!route && !actions) return [];
  if (!targetKey) throw new Error("使用 --click、--hover 或 --route 时，请通过 --key 指定目标词条");
  return [parseTriggerPlan({
    version: 1, targetKey, route,
    steps: [...(actions ?? []), { type: "waitForKey", key: targetKey, timeoutMs: 5_000 }],
  })];
}

// Opening an implicit task route before a clipboard seed can consume a
// one-shot mock or let the app read an empty clipboard during startup.
export function hasInitialNavigation(plan: ParsedTriggerPlan): boolean {
  return Boolean(plan.route) || plan.steps.find(step => step.type !== "setClipboard")?.type === "goto";
}

export function withTaskRoute(plan: ParsedTriggerPlan, task: StoredTask): ParsedTriggerPlan {
  if (hasInitialNavigation(plan)) return plan;
  return { ...plan, route: preferredAgentRoute(task) ?? "/" };
}

export async function executeRunPlans(
  store: StateStore, projectRoot: string, sessionId: string, plans: ParsedTriggerPlan[], deadlineAt: string,
) {
  // Validate the entire batch before the first browser action. Never turn a
  // missed automatic capture into an implicit click or repeat a saved action.
  const tasks = plans.map(plan => {
    const task = store.taskByKey(sessionId, plan.targetKey);
    if (!task) throw new Error(`交互计划的词条不在会话范围内：${plan.targetKey}`);
    return task;
  });
  const results: Array<{ keyPath: string; status: string; mockHits?: MockHit[]; error?: string; code?: string; details?: Record<string, unknown> }> = [];
  for (const [index, plan] of plans.entries()) {
    const task = store.task(tasks[index]!.id)!;
    const keyPath = task.keyPath;
    if (Date.now() >= Date.parse(deadlineAt)) {
      results.push({ keyPath, status: "deadline_reached" });
      break;
    }
    if (task.status !== "needs_agent") {
      results.push({ keyPath, status: task.status });
      continue;
    }
    try {
      const { evidence } = await callService<{ evidence: CollectedEvidence }>(projectRoot, "/api/agent/execute", {
        method: "POST",
        body: JSON.stringify({ taskId: task.id, plan: withTaskRoute(plan, task) }),
      });
      results.push({ keyPath, status: "captured", mockHits: evidence.mockHits });
    } catch (error) {
      results.push({
        keyPath, status: store.task(task.id)!.status, error: error instanceof Error ? error.message : String(error),
        ...(error instanceof ServicePlanError ? { code: error.code, details: error.details } : {}),
      });
    }
  }
  return results;
}
