import { describe, expect, it } from "vitest";
import { parseTriggerPlan } from "./plan.js";

describe("TriggerPlan", () => {
  it("accepts a bounded declarative plan", () => {
    const plan = parseTriggerPlan({
      version: 1,
      targetKey: "users.form.required",
      route: "/users/create",
      mocks: [{ id: "save-error", url: "/api/users", method: "post", status: 500 }],
      steps: [
        { type: "capture" },
        { type: "click", locator: { kind: "role", value: "button", name: "保存" } },
        { type: "waitForKey", key: "users.form.required" },
      ],
    });
    expect(plan.mocks[0]!.method).toBe("POST");
    expect(plan.steps[0]).toEqual({ type: "capture" });
  });

  it("accepts a bounded zero-based index for intentionally repeated locators", () => {
    const plan = parseTriggerPlan({
      version: 1,
      targetKey: "rows.delete",
      steps: [
        { type: "click", locator: { kind: "testId", value: "delete-row", index: 0 } },
      ],
    });
    expect(plan.steps[0]).toMatchObject({ locator: { index: 0 } });
  });

  it("rejects duplicate Mock IDs instead of silently replacing a required response", () => {
    expect(() => parseTriggerPlan({
      version: 1, targetKey: "orders.warning",
      mocks: [{ id: "orders", url: "/orders" }, { id: "orders", url: "/policy" }],
      steps: [{ type: "capture" }],
    })).toThrow(/IDs must be unique/);
  });

  it("rejects arbitrary script execution and excessive waits", () => {
    expect(() => parseTriggerPlan({ version: 1, targetKey: "a", steps: [{ type: "evaluate", script: "fetch('/secret')" }] })).toThrow();
    expect(() => parseTriggerPlan({ version: 1, targetKey: "a", steps: [{ type: "wait", milliseconds: 60_000 }] })).toThrow();
    expect(() => parseTriggerPlan({ version: 1, targetKey: "a", steps: [{ type: "fill", locator: { kind: "testId", value: "secret" }, valueFromEnv: "HOME" }] })).toThrow();
  });
});

it("validates pointer bounds and required waitForMock references before navigation", () => {
  const base = {
    version: 1, targetKey: "orders.warning",
    mocks: [{ id: "list", url: "/api/orders", query: { tab: "late" }, requestBody: { page: 2 }, once: true }],
  };
  const locator = { kind: "css", value: "canvas" };
  for (const step of [
    { type: "drag", locator },
    { type: "drag", locator, to: { x: 1, y: 2 }, steps: 101 },
    { type: "wheel", locator, deltaY: 0 },
    { type: "clickAt", locator, position: { x: -1, y: 2 } },
    { type: "waitForMock", id: "list", count: 2 },
    { type: "waitForMock", id: "typo" },
    { type: "explore", maxSteps: 61 },
  ]) {
    expect(() => parseTriggerPlan({ ...base, steps: [step] })).toThrow();
  }
  expect(parseTriggerPlan({ ...base, steps: [
    { type: "waitForMock", id: "list" }, { type: "waitForLocator", locator },
    { type: "wheel", locator, deltaX: 100, deltaY: 0 },
    { type: "drag", locator, target: { kind: "css", value: "#drop" } },
    { type: "explore" },
  ] }).steps).toHaveLength(5);
});

it("only defaults to exploration for non-empty data scenarios without explicit steps", () => {
  const base = { version: 1, targetKey: "orders.detail", route: "/orders" };
  const mocks = [{ id: "list", url: "/api/orders", body: { items: [{ id: 42 }] } }];
  expect(parseTriggerPlan({ ...base, mocks }).steps).toEqual([{ type: "explore" }]);
  const steps = [{ type: "waitForKey", key: base.targetKey }];
  expect(parseTriggerPlan({ ...base, mocks, steps }).steps).toEqual(steps);
  expect(() => parseTriggerPlan(base)).toThrow();
  expect(() => parseTriggerPlan({ ...base, mocks, steps: [] })).toThrow();
});
