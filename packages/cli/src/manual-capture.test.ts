import { expect, it, vi } from "vitest";
import { ProjectConfigSchema } from "@collect-i18n/core";
import { LocalService } from "./service.js";

vi.mock("./artifacts.js", () => ({ archivePlan: vi.fn() }));

function manualFixture() {
  const sessionId = "test";
  const keyPath = "dialog.confirm";
  const task = {
    id: "task", sessionId, keyPath, status: "needs_manual",
    routeHints: [{ path: "/models", confidence: 0.9, source: "router_config" }],
  };
  const saved = { key: keyPath, screenshotPath: "/evidence/confirm.png", source: "manual" };
  const store = {
    taskByKey: () => task,
    markTask: vi.fn(),
    startManual: vi.fn(),
    addEvidence: vi.fn(() => { task.status = "captured"; return "evidence"; }),
  };
  const collector = {
    setMockRules: vi.fn(),
    isBlank: () => true,
    open: vi.fn(),
    activePage: { url: () => "http://localhost/#/current" },
    executePlan: vi.fn(async () => saved),
    waitForKey: vi.fn(async () => ({ key: keyPath })),
    capture: vi.fn(async () => saved),
    listenAndCapture: vi.fn(async () => saved),
    inspectRuntime: vi.fn(async () => ({ snapshots: [] })),
  };
  const service = new LocalService({ config: ProjectConfigSchema.parse({ projectRoot: "/test" }), sessionId });
  const manual = service as unknown as {
    startManual: (sessionId: string, key: string) => Promise<{ listening: boolean }>;
    captureManual: (sessionId: string, key: string, plan?: unknown) => Promise<unknown>;
  };
  const finished = vi.fn();
  Object.assign(service, { store, collector: async () => collector, kickDeterministicQueue: finished });
  return { collector, manual, store, task, sessionId, keyPath, saved, finished };
}

it("opens the hinted route on an empty browser and retries a diagnosed screenshot timeout", async () => {
  const { collector, manual, store, sessionId, keyPath, saved, finished } = manualFixture();
  collector.capture.mockRejectedValueOnce(new Error("Timeout 20000ms exceeded"));
  expect(await manual.startManual(sessionId, keyPath)).toMatchObject({ listening: true });
  await vi.waitFor(() => expect(finished).toHaveBeenCalledOnce());
  expect(collector.open).toHaveBeenCalledWith("/models");
  expect(store.markTask).toHaveBeenCalledWith("task", "needs_manual", "Timeout 20000ms exceeded", ["needs_manual"]);
  expect(store.addEvidence).toHaveBeenCalledExactlyOnceWith("task", saved);
});

it("saves the live page once, preserving an open dialog even when sibling collection fails", async () => {
  const { collector, manual, store, sessionId, keyPath, saved } = manualFixture();
  collector.isBlank = () => false;
  collector.inspectRuntime.mockRejectedValueOnce(new Error("dialog closed"));
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await expect(manual.captureManual("other", keyPath)).rejects.toThrow("会话");
    expect(await manual.captureManual(sessionId, keyPath)).toMatchObject({ evidenceId: "evidence", evidence: saved });
    expect(await manual.captureManual(sessionId, keyPath)).toMatchObject({ captured: true, reused: true });
    expect(collector.open).not.toHaveBeenCalled();
    expect(store.markTask).not.toHaveBeenCalled();
    expect(store.addEvidence).toHaveBeenCalledExactlyOnceWith("task", saved);
  } finally { log.mockRestore(); }
});

it("replays a mount request on the open route for manual loading-state capture", async () => {
  const { collector, manual, sessionId, keyPath } = manualFixture();
  collector.isBlank = () => false;
  await manual.captureManual(sessionId, keyPath, {
    version: 1, targetKey: keyPath, mocks: [{ id: "records", url: "/api/records", delayMs: 3000 }],
    steps: [{ type: "waitForMockPending", id: "records" }, { type: "capture" }, { type: "waitForMock", id: "records" }],
  });
  expect(collector.open).not.toHaveBeenCalled();
  expect(collector.executePlan).toHaveBeenCalledWith(expect.objectContaining({
    route: "http://localhost/#/current",
  }), "manual", expect.any(Function));
});

it.each([[true, "/models"], [false, "http://localhost/#/current"]] as const)(
  "installs a manual data-only plan before loading the route (blank=%s)", async (blank, route) => {
    const { collector, manual, sessionId, keyPath } = manualFixture();
    collector.isBlank = () => blank;
    await manual.captureManual(sessionId, keyPath, {
      version: 1, targetKey: keyPath, mocks: [{ id: "records", url: "/api/records" }],
      steps: [{ type: "waitForKey", key: keyPath }],
    });
    expect(collector.open).not.toHaveBeenCalled();
    expect(collector.executePlan).toHaveBeenCalledWith(expect.objectContaining({
      route, mocks: [expect.objectContaining({ id: "records" })],
    }), "manual", expect.any(Function));
  },
);
