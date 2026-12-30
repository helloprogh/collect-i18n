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

  it("bounds an exact one-shot UI timer extension to a same-page action and capture", () => {
    const parse = (steps: unknown[]) => parseTriggerPlan({ version: 1, targetKey: "hint", steps });
    const arm = { type: "extendTimer", fromMs: 250, toMs: 2000 };
    const click = { type: "click", locator: { kind: "css", value: "#load" } };
    const capture = { type: "capture" };
    const steps = [arm, click, { type: "waitForKey", key: "hint" }, capture];
    expect(parse(steps).steps).toEqual(steps);
    for (const bad of [
      [arm, capture], [arm, click], [arm, arm, click, capture], [capture, arm, click, capture],
      [arm, { type: "reload" }, click, capture], [arm, { type: "explore" }, capture],
      [{ ...arm, toMs: 100 }, click, capture], [{ ...arm, fromMs: 0 }, click, capture],
      [{ ...arm, toMs: 10001 }, click, capture], [{ ...arm, code: "foo" }, click, capture],
    ]) expect(() => parse(bad)).toThrow();
  });

  it("validates bounded clipboard steps and keeps them separate from held inputs", () => {
    const locator = { kind: "css", value: "#board" };
    const parse = (steps: unknown[]) => parseTriggerPlan({ version: 1, targetKey: "hint", steps });
    const steps = [
      { type: "setClipboard", text: "" }, { type: "copy" }, { type: "copy", locator, selectAll: false },
      { type: "waitForClipboard", timeoutMs: 500 }, { type: "waitForClipboard", text: "图层" },
      { type: "paste" }, { type: "paste", text: "图层", html: "<b>图层</b>", locator },
      { type: "setClipboard", text: "a".repeat(10_000), html: "<p>示例</p>" },
    ];
    expect(parse(steps).steps).toEqual(steps);
    for (const step of [
      { type: "copy", selectAll: true }, { type: "paste", html: "<b>图层</b>" },
      { type: "paste", text: "x", html: "" }, { type: "paste", text: "x".repeat(10_001) },
      { type: "setClipboard" }, { type: "setClipboard", text: "x", html: "x".repeat(10_001) },
      { type: "setClipboard", text: "x", path: "/tmp/file" }, { type: "paste", timeoutMs: 10 },
      { type: "waitForClipboard", text: 1 }, { type: "waitForClipboard", timeoutMs: 30_001 },
    ]) expect(() => parse([step])).toThrow();
    expect(() => parse([{ type: "mouseDown", locator }, { type: "paste" }, { type: "mouseUp" }])).toThrow();
    expect(() => parse([{ type: "keyDown", key: "Alt" }, { type: "copy" }, { type: "keyUp", key: "Alt" }])).toThrow();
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

  it("allows only paired presses with bounded moves, waits and captures while held", () => {
    const locator = { kind: "css", value: ".node" };
    const down = { type: "mouseDown", locator, position: { x: 10, y: 5 } };
    const move = { type: "mouseMove", deltaX: -40, deltaY: 80, steps: 12 };
    const up = { type: "mouseUp" };
    const plan = (steps: unknown[]) => parseTriggerPlan({ version: 1, targetKey: "hint", steps });
    const steps = [
      down, move, { type: "waitForLocator", locator }, { type: "mouseMove", locator },
      { type: "waitForKey", key: "hint" }, { type: "capture" }, up, down, up,
    ];
    expect(plan(steps).steps).toEqual(steps);
    for (const invalid of [
      [move], [up], [down], [down, down, up], [down, up, move], [down, up, up],
      [down, { type: "click", locator }, up], [down, { type: "reload" }, up],
      [down, { type: "explore" }, up], [down, { type: "goto", path: "/" }, up],
      [down, { type: "mouseMove" }, up], [down, { ...move, steps: 101 }, up],
      [down, { ...move, locator }, up], [down, { ...move, deltaX: 0, deltaY: 0 }, up],
      [down, { ...move, position: { x: 1, y: 2 } }, up], [down, { ...move, deltaY: -100_001 }, up],
    ]) expect(() => plan(invalid)).toThrow();
  });

  it("rejects duplicate Mock IDs instead of silently replacing a required response", () => {
    expect(() => parseTriggerPlan({
      version: 1, targetKey: "orders.warning",
      mocks: [{ id: "orders", url: "/orders" }, { id: "orders", url: "/policy" }],
      steps: [{ type: "capture" }],
    })).toThrow(/IDs must be unique/);
  });

  it("pairs keyboard holds and releases a combined gesture in reverse order", () => {
    const locator = { kind: "css", value: "#board" };
    const down = { type: "keyDown", key: "Shift", locator };
    const up = { type: "keyUp", key: "Shift" };
    const press = { type: "mouseDown", locator };
    const release = { type: "mouseUp" };
    const plan = (steps: unknown[]) => parseTriggerPlan({ version: 1, targetKey: "hint", steps });
    const steps = [
      { type: "focus", locator }, down, { type: "hover", locator },
      press, { type: "mouseMove", deltaY: 80 }, { type: "capture" }, release, up, { type: "blur", locator },
    ];
    expect(plan(steps).steps).toEqual(steps);
    for (const invalid of [
      [down], [up], [down, down, up], [down, { ...up, key: "Alt" }],
      [down, press, up, release], [press, down, release, up],
      [down, { type: "click", locator }, up], [down, { type: "reload" }, up],
      [{ ...down, key: "Enter" }, { ...up, key: "Enter" }],
    ]) expect(() => plan(invalid)).toThrow();
  });

  it("only waits for in-flight mock requests with known, required delayed responses", () => {
    const rule = { id: "list", url: "/list", delayMs: 4000 };
    const plan = (mocks: unknown[]) => parseTriggerPlan({
      version: 1, targetKey: "loading", mocks, steps: [
        { type: "waitForMockPending", id: "list" }, { type: "capture" }, { type: "waitForMock", id: "list" },
      ],
    });
    expect(plan([rule]).steps).toHaveLength(3);
    for (const rules of [[], [{ ...rule, optional: true }], [{ ...rule, delayMs: 0 }], [{ ...rule, id: "other" }]]) {
      expect(() => plan(rules)).toThrow(/waitForMockPending/);
    }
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
