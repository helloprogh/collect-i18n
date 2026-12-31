import { jsonInput } from "./input.js";
import { archiveBatch, archivePlan } from "./artifacts.js";
import type { Command } from "commander";
import { parseTriggerPlan, planSettings, type CollectedEvidence, type MockHit, type ParsedTriggerPlan, type TriggerPlan } from "@collect-i18n/runner";
import { callService, maxJsonBytes, ServicePlanError } from "./service-client.js";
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
    .option("--plan-file <file>", "指定 TriggerPlan JSON，- 表示标准输入，run 也接受计划数组");
}

export async function interactionPlans(options: InteractionOptions, targetKey?: string, allowMany = false): Promise<ParsedTriggerPlan[]> {
  const { route, actions, planFile } = options;
  if (planFile) {
    if (route || actions) throw new Error("--plan-file 不能与 --route、--click 或 --hover 混用");
    const value = JSON.parse(await jsonInput(planFile));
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
  const actions = plan.steps[0]?.type === "stage" ? plan.steps.slice(1) : plan.steps;
  return Boolean(plan.route) || actions.find(step => step.type !== "setClipboard")?.type === "goto";
}

export function withTaskRoute(plan: ParsedTriggerPlan, task: StoredTask): ParsedTriggerPlan {
  if (hasInitialNavigation(plan)) return plan;
  return { ...plan, route: preferredAgentRoute(task) ?? "/" };
}

/** Validate the entire batch before the first browser action. An archived
 * recipe alone is never consent to replay it. Only run explicitly supplied plans. */
function validateRunPlans(store: StateStore, sessionId: string, plans: ParsedTriggerPlan[]) {
  return plans.map(raw => {
    const task = store.taskByKey(sessionId, raw.targetKey);
    if (!task) throw new Error(`交互计划的词条不在会话范围内：${raw.targetKey}`);
    const plan = withTaskRoute(raw, task);
    // A preceding attempt may switch the task to manual recovery. Check
    // both wire formats now, before an earlier plan can run or be archived.
    const bytes = Math.max(
      Buffer.byteLength(JSON.stringify({ taskId: task.id, plan })),
      Buffer.byteLength(JSON.stringify({ sessionId, keyPath: task.keyPath, plan })),
    );
    if (bytes > maxJsonBytes) throw new Error(`词条 ${plan.targetKey} 的计划超过 ${maxJsonBytes} 字节，请缩减 Mock 数据或拆分计划`);
    return { id: task.id, initialStatus: task.status, plan };
  });
}

export function previewRunPlans(store: StateStore, sessionId: string, plans: ParsedTriggerPlan[]) {
  return validateRunPlans(store, sessionId, plans).map(({ plan, initialStatus }) => {
    const stages = plan.steps.flatMap((step, i) => step.type === "stage"
      ? [{ id: step.id, index: i + 1, requiredMockIds: step.mocks.filter(m => !m.optional).map(m => m.id) }] : []);
    return {
      targetKey: plan.targetKey, initialStatus, skip: ["captured", "skipped"].includes(initialStatus),
      ...planSettings(plan), steps: plan.steps.length, stages,
      requiredMockIds: plan.mocks.filter(m => !m.optional).map(m => m.id),
      captureSteps: plan.steps.flatMap((step, i) => step.type === "capture" ? [i + 1] : []),
    };
  });
}

export function prepareRunPlans(store: StateStore, sessionId: string, plans: ParsedTriggerPlan[]) {
  const batch = validateRunPlans(store, sessionId, plans);
  return batch.map(item => ({ ...item, planFile: archivePlan(store, sessionId, item.plan) }));
}

interface PlanResult {
  keyPath: string;
  status: string;
  planFile?: string;
  mockHits?: MockHit[];
  additionalKeys?: string[];
  error?: string;
  code?: string;
  details?: Record<string, unknown>;
}

type Batch = ReturnType<typeof prepareRunPlans>;

/** An earlier failure can be resolved by a later checkpoint. Preserve each
 * attempt, but drive the next batch from the final state of distinct keys. */
function finishBatch(store: StateStore, sessionId: string, batch: Batch, results: PlanResult[], startedAt: string) {
  if (!batch.length) return;
  const statuses = new Map(store.listTaskSummaries(sessionId, []).map(task => [task.keyPath, task.status]));
  const targets = [...new Set(results.map(item => item.keyPath))];
  const unresolvedKeys = targets.filter(key => !["captured", "skipped"].includes(statuses.get(key)!));
  const recoveredKeys = [...new Set(results.filter(item => item.error && statuses.get(item.keyPath) === "captured")
    .map(item => item.keyPath))];
  const attempts = results.map((item, index) => ({
    ...item, planFile: batch[index]!.planFile, initialStatus: batch[index]!.initialStatus,
    executed: Boolean(item.error || item.status === "captured" && item.planFile),
    finalStatus: statuses.get(item.keyPath),
  }));
  // Count real primary and checkpoint gains once, even after a later retry
  // skips a target, or the final step of a productive plan fails.
  const gained = new Set<string>();
  for (const item of attempts) {
    if (item.executed && item.status === "captured") gained.add(item.keyPath);
    for (const key of item.additionalKeys ?? []) if (statuses.get(key) === "captured") gained.add(key);
  }
  const summary = {
    newCaptures: gained.size, plans: batch.length, targets: targets.length, executed: attempts.filter(item => item.executed).length,
    captured: targets.filter(key => statuses.get(key) === "captured").length,
    skipped: targets.filter(key => statuses.get(key) === "skipped").length,
    unresolved: unresolvedKeys.length, recovered: recoveredKeys.length, unresolvedKeys, recoveredKeys,
  };
  return { ...summary, reportPath: archiveBatch(store, sessionId, { startedAt, ...summary, attempts }) };
}

export async function executeRunPlans(
  store: StateStore, projectRoot: string, sessionId: string, batch: Batch,
  options: { deadlineAt?: string; deferred?: boolean; reportPaths?: boolean } = {},
) {
  const stopAt = options.deadlineAt ? Date.parse(options.deadlineAt) : Infinity;
  const startedAt = new Date().toISOString();
  const results: PlanResult[] = [];
  for (const { id, plan, planFile } of batch) {
    // Earlier checkpoints can capture siblings or transfer the current key
    // to manual recovery. Read the live task before deciding which API to use.
    const task = store.task(id)!;
    const keyPath = task.keyPath;
    const manual = task.status === "needs_manual" || task.status === "failed";
    if (task.status === "captured" || task.status === "skipped") {
      results.push({ keyPath, status: task.status });
      continue;
    }
    if (Date.now() >= stopAt || options.deferred || (!manual && task.status !== "needs_agent")) {
      results.push({ keyPath, status: Date.now() >= stopAt ? "deadline_reached" : "deferred", planFile });
      continue;
    }
    try {
      const { evidence, additionalEvidence } = await callService<{
        evidence?: CollectedEvidence; additionalEvidence?: Array<{ keyPath: string }>;
      }>(projectRoot, manual ? "/api/manual/capture" : "/api/agent/execute", {
        method: "POST", body: JSON.stringify(manual ? { sessionId, keyPath, plan } : { taskId: id, plan }),
      });
      results.push({
        keyPath, status: "captured", mockHits: evidence?.mockHits,
        planFile, additionalKeys: additionalEvidence?.map(item => item.keyPath),
      });
    } catch (error) {
      results.push({
        keyPath, planFile, status: store.task(id)!.status, error: error instanceof Error ? error.message : String(error),
        ...(error instanceof ServicePlanError ? {
          code: error.code, details: error.details,
          additionalKeys: Array.isArray(error.details.additionalKeys) ? error.details.additionalKeys : undefined,
        } : {}),
      });
    }
  }
  const summary = finishBatch(store, sessionId, batch, results, startedAt);
  const interactions = options.reportPaths ? results : results.map(item => {
    if (item.status !== "captured" || item.error) return item;
    const { planFile, additionalKeys, ...compact } = item;
    return compact;
  });
  return { interactions, batch: summary };
}
