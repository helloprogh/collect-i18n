import { afterEach, describe, expect, it, vi } from "vitest";
import { api, parseManualMocks, type SessionEvent } from "./api.js";

function response(data: unknown): Response {
  return new Response(JSON.stringify({ ok: true, data }), {
    headers: { "content-type": "application/json" },
  });
}

afterEach(() => vi.unstubAllGlobals());

describe("Studio API client", () => {
  it("loads every event page instead of stopping at the service page limit", async () => {
    const firstPage = Array.from({ length: 200 }, (_, index): SessionEvent => ({
      id: index + 1,
      type: "agent.plan_saved",
      created_at: new Date(index).toISOString(),
      data: {},
    }));
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ items: firstPage, nextAfter: 200, hasMore: true }))
      .mockResolvedValueOnce(response({ items: [{ id: 201, type: "task.captured", created_at: new Date(201).toISOString(), data: {} }], nextAfter: 201, hasMore: false }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(api.events("session_test")).resolves.toHaveLength(201);
    expect(fetchMock).toHaveBeenNthCalledWith(1, "/api/events?session=session_test&after=0&limit=500", undefined);
    expect(fetchMock).toHaveBeenNthCalledWith(2, "/api/events?session=session_test&after=200&limit=500", undefined);
  });

  it("loads all task cursor pages", async () => {
    const task = (keyPath: string) => ({ id: keyPath, sessionId: "session_test", keyPath, status: "captured", stage: "agent", chinese: keyPath, relativeFile: "page.json", routeHints: [], actionHints: [], attempts: 1 });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ items: [task("a")], nextAfterKey: "a", hasMore: true }))
      .mockResolvedValueOnce(response({ items: [task("b")], nextAfterKey: null, hasMore: false }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(api.tasks("session_test")).resolves.toHaveLength(2);
    expect(fetchMock).toHaveBeenNthCalledWith(2, "/api/tasks?session=session_test&limit=250&afterKey=a", undefined);
  });

  it("listens without opening a window and forwards ordered manual actions to the same session", async () => {
    const send = vi.fn()
      .mockResolvedValueOnce(response({ listening: true }))
      .mockResolvedValueOnce(response({ captured: true }));
    vi.stubGlobal("fetch", send);
    const target = { sessionId: "session_test", keyPath: "form.save", route: "/users", mocks: [] };
    await expect(api.manualCapture(target, [])).resolves.toEqual({ listening: true });
    expect(send.mock.calls[0]![0]).toBe("/api/manual/open");
    expect(JSON.parse(send.mock.calls[0]![1].body)).toEqual(target);
    await expect(api.manualCapture(target, [{ type: "click", selector: "  " }])).rejects.toThrow("CSS");
    expect(send).toHaveBeenCalledTimes(1);
    await expect(api.manualCapture(target, [
      { type: "hover", selector: "#menu" },
      { type: "click", selector: " #edit " },
    ])).resolves.toEqual({ captured: true });
    expect(send.mock.calls[1]![0]).toBe("/api/manual/capture");
    expect(JSON.parse(send.mock.calls[1]![1].body)).toEqual({
      sessionId: target.sessionId, keyPath: target.keyPath,
      plan: {
        version: 1, targetKey: target.keyPath, route: target.route, mocks: [],
        steps: [
          { type: "hover", locator: { kind: "css", value: "#menu" } },
          { type: "click", locator: { kind: "css", value: "#edit" } },
        ],
      },
    });
  });

  it("runs first-load mocks and mocks with ordered interactions as bounded capture plans", async () => {
    const send = vi.fn().mockImplementation(() => Promise.resolve(response({ captured: true })));
    vi.stubGlobal("fetch", send);
    const mocks = parseManualMocks([
      { id: "mock-1", url: " /api/orders ", method: "GET", status: 200, body: '[{"id":3}]' },
      { id: "mock-3", url: "/api/policy", method: "POST", status: 403, body: "" },
    ]);
    const target = { sessionId: "s", keyPath: "orders.blocked", route: "/orders", mocks };
    await api.manualCapture(target, []);
    await api.manualCapture(target, [{ type: "hover", selector: "#menu" }, { type: "click", selector: "#order" }]);
    expect(send).toHaveBeenCalledTimes(2);
    for (const [index, [url, init]] of send.mock.calls.entries()) {
      expect(url).toBe("/api/manual/capture");
      expect(JSON.parse(init.body).plan).toEqual({
        version: 1, targetKey: target.keyPath, route: target.route,
        mocks: [
          { id: "mock-1", url: "/api/orders", method: "GET", status: 200, body: [{ id: 3 }] },
          { id: "mock-3", url: "/api/policy", method: "POST", status: 403, body: {} },
        ],
        steps: index === 0 ? [{ type: "waitForKey", key: target.keyPath, timeoutMs: 10_000 }] : [
          { type: "hover", locator: { kind: "css", value: "#menu" } },
          { type: "click", locator: { kind: "css", value: "#order" } },
        ],
      });
    }
  });

  it("identifies invalid Mock rules before a manual capture", () => {
    const rule = { id: "mock-3", url: "/api/orders", method: "GET", status: 200, body: "" };
    expect(() => parseManualMocks([{ ...rule, url: "  " }])).toThrow(/mock-3.*路径/);
    expect(() => parseManualMocks([{ ...rule, body: "{bad" }])).toThrow(/mock-3.*JSON/);
    expect(() => parseManualMocks([{ ...rule, status: 0 }])).toThrow(/mock-3.*状态码/);
    expect(() => parseManualMocks(Array(31).fill(rule))).toThrow(/30/);
  });

  it("reports a clear error when health data has no session id", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response({})));
    await expect(api.health()).rejects.toThrow("sessionId");
  });
});
