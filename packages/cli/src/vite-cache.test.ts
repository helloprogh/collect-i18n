import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InlineConfig, ViteDevServer } from "vite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCollectorViteServer } from "./vite-cache.js";

describe("collector Vite cache", () => {
  let base: string;
  let root: string;
  let shared: string;
  let state: string;
  const createServer = vi.fn<(config: InlineConfig) => Promise<ViteDevServer>>();
  const vite = { createServer, runnerImport: vi.fn() };

  beforeEach(async () => {
    createServer.mockReset().mockResolvedValue({} as ViteDevServer);
    base = await mkdtemp(join(tmpdir(), "collect-vite-"));
    root = join(base, "worktree");
    shared = join(base, "original", "node_modules");
    state = join(base, "state");
    await mkdir(shared, { recursive: true });
    await mkdir(root);
  });

  afterEach(async () => {
    await rm(base, { recursive: true, force: true });
  });

  it("leaves hoisted dependencies and ordinary package links alone", async () => {
    await createCollectorViteServer(vite, state, { root });
    await mkdir(join(root, "node_modules"));
    await symlink(shared, join(root, "node_modules", "vue"), "junction");
    await createCollectorViteServer(vite, state, { root });
    expect(createServer.mock.calls).toEqual([[{ root }], [{ root }]]);
  });

  it("isolates the optimizer per worktree without changing fs access or the default loader", async () => {
    const other = join(base, "other");
    await mkdir(other);
    await symlink(shared, join(root, "node_modules"), "junction");
    await symlink(shared, join(other, "node_modules"), "junction");
    await createCollectorViteServer(vite, state, { root });
    await createCollectorViteServer(vite, join(base, "other-state"), { root: other });
    expect(createServer.mock.calls).toEqual([
      [{ root, cacheDir: join(state, "vite-cache") }],
      [{ root: other, cacheDir: join(base, "other-state", "vite-cache") }],
    ]);
  });

  it.each(["EACCES", "EROFS", "EPERM"])("retries the config with runner on %s in .vite-temp", async code => {
    await symlink(shared, join(root, "node_modules"), "junction");
    const temp = join(root, "node_modules", ".vite-temp");
    const path = code === "EROFS" ? temp : join(temp, "vite.config.ts.timestamp-1.mjs");
    createServer.mockRejectedValueOnce(Object.assign(new Error(), { code, path }));
    await createCollectorViteServer(vite, state, { root });
    const isolated = { root, cacheDir: join(state, "vite-cache") };
    expect(createServer.mock.calls).toEqual([[isolated], [{ ...isolated, configLoader: "runner" }]]);
  });

  it("preserves unrelated errors and does not retry on Vite without a runner", async () => {
    await symlink(shared, join(root, "node_modules"), "junction");
    const denied = Object.assign(new Error(), { code: "EACCES", path: join(root, "vite.config.ts") });
    createServer.mockRejectedValue(denied);
    await expect(createCollectorViteServer(vite, state, { root })).rejects.toBe(denied);
    denied.path = join(root, "node_modules", ".vite-temp");
    await expect(createCollectorViteServer({ createServer }, state, { root })).rejects.toBe(denied);
    expect(createServer).toHaveBeenCalledTimes(2);
  });
});
