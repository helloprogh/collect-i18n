import { Command } from "commander";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { hasInitialNavigation, interactionPlans, withInteractions } from "./interactions.js";

it("keeps explicit navigation after a clipboard seed ahead of the inferred task route", () => {
  const base = { version: 1 as const, targetKey: "dialog.title", mocks: [] };
  const seed = { type: "setClipboard", text: "示例" } as const;
  expect(hasInitialNavigation({ ...base, steps: [seed, { type: "goto", path: "/import" }] })).toBe(true);
  expect(hasInitialNavigation({ ...base, steps: [seed, { type: "paste" }] })).toBe(false);
  expect(hasInitialNavigation({ ...base, steps: [
    { type: "stage", id: "pick", mocks: [] }, seed, { type: "goto", path: "/import" },
  ] })).toBe(true);
});

it("preserves repeated hover/click order and targets the selected key", async () => {
  const command = withInteractions(new Command());
  command.parse(["--hover", "#menu", "--click", "#create", "--hover", "#help"], { from: "user" });
  const [plan] = await interactionPlans(command.opts(), "dialog.title");
  expect(plan?.steps).toEqual([
    { type: "hover", locator: { kind: "css", value: "#menu" } },
    { type: "click", locator: { kind: "css", value: "#create" } },
    { type: "hover", locator: { kind: "css", value: "#help" } },
    { type: "waitForKey", key: "dialog.title", timeoutMs: 5_000 },
  ]);
  await expect(interactionPlans(command.opts())).rejects.toThrow("--key");
  await expect(interactionPlans({ ...command.opts(), planFile: "x" })).rejects.toThrow("混用");
});

it("validates plan files and their correlation before browser actions", async () => {
  const dir = await mkdtemp(join(tmpdir(), "collect-i18n-plan-"));
  try {
    const planFile = join(dir, "plan.json");
    const plans = ["a", "b"].map(targetKey => ({ version: 1, targetKey, steps: [{ type: "capture" }] }));
    await writeFile(planFile, JSON.stringify(plans));
    expect(await interactionPlans({ planFile }, undefined, true)).toHaveLength(2);
    await expect(interactionPlans({ planFile })).rejects.toThrow("数量");
    await writeFile(planFile, JSON.stringify(plans[0]));
    await expect(interactionPlans({ planFile }, "b")).rejects.toThrow("不一致");
    await writeFile(planFile, JSON.stringify({ ...plans[0], steps: [{ type: "script" }] }));
    await expect(interactionPlans({ planFile })).rejects.toThrow();
  } finally { await rm(dir, { recursive: true, force: true }); }
});
