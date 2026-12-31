import {
  MockRuleSchema,
  MockRulesSchema,
  type MockHit,
  PlanLocatorSchema,
  PlanStepSchema,
  TriggerPlanSchema,
  type MockRuleInput,
  type ParsedTriggerPlan,
  type PlanLocator,
  type TriggerPlan,
} from "@collect-i18n/core";

export const locatorSchema = PlanLocatorSchema;
export const mockRuleSchema = MockRuleSchema;
export const mockRulesSchema = MockRulesSchema;
export const planStepSchema = PlanStepSchema;
export const triggerPlanSchema = TriggerPlanSchema;

export type { MockHit, ParsedTriggerPlan, PlanLocator, TriggerPlan };
export type MockRule = MockRuleInput;

export function parseTriggerPlan(value: unknown): ParsedTriggerPlan {
  return triggerPlanSchema.parse(value);
}

/** Use the same limits for CLI preflight and for the live browser. */
export function planSettings(plan: ParsedTriggerPlan, runnerTimeoutMs?: number) {
  const staged = plan.steps[0]?.type === "stage";
  const usesAxios = plan.mocks.some(mock => mock.transport === "axios") ||
    plan.steps.some(step => step.type === "stage" && step.mocks.some(mock => mock.transport === "axios"));
  const defaultTimeout = staged || plan.steps.length > 40 ? 180_000 : 90_000;
  return {
    timeoutMs: Math.min(plan.timeoutMs ?? runnerTimeoutMs ?? defaultTimeout, runnerTimeoutMs ?? Infinity),
    usesAxios,
    blockUnmockedWrites: staged || usesAxios || plan.blockUnmockedWrites === true,
  };
}
