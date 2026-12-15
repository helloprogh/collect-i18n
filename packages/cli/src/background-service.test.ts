import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BackgroundStartError, launchBackground, removeDescriptorIfMatches } from "./background-service.js";
import { readServiceDescriptor, serviceDescriptorPath } from "./service-client.js";
import { isPidAlive, serviceLockPath } from "./service-lock.js";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "collect-daemon-"));
  vi.stubEnv("COLLECT_I18N_STATE_DIR", join(root, "state"));
  vi.stubEnv("COLLECT_I18N_START_TIMEOUT_MS", "5000");
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

function descriptor() {
  return {
    pid: process.pid, projectRoot: root, sessionId: "session", startedAt: new Date().toISOString(),
    serviceUrl: "http://127.0.0.1:5080", studioUrl: "http://127.0.0.1:5080/auth", capability: "x".repeat(32),
  };
}

describe("detached service startup", () => {
  it("returns the child's descriptor only once the health endpoint confirms the same session", async () => {
    const path = serviceDescriptorPath(root);
    const script = `
      const server = require('node:http').createServer((req, res) => {
        if (req.url === '/api/health') {
          return res.end(JSON.stringify({ ok: true, data: { sessionId: 'session' } }));
        }
        res.end('stopping');
        server.close();
      });
      server.listen(0, '127.0.0.1', () => {
        const url = 'http://127.0.0.1:' + server.address().port;
        require('node:fs').writeFileSync(${JSON.stringify(path)}, JSON.stringify({
          ...${JSON.stringify(descriptor())}, serviceUrl: url, studioUrl: url, pid: process.pid,
        }));
      });
      setTimeout(() => process.exit(1), 5000).unref();
    `;
    const started = await launchBackground(root, "session", ["-e", script]);
    try {
      expect(started.pid).not.toBe(process.pid);
      expect(started.sessionId).toBe("session");
      expect(isPidAlive(started.pid)).toBe(true);
    } finally {
      await fetch(new URL("/stop", started.serviceUrl));
    }
  });

  it("reports an asynchronous spawn error and allows a foreground retry", async () => {
    await expect(launchBackground(join(root, "missing"), "session", ["-e", ""])).rejects.toMatchObject({
      name: "BackgroundStartError", canRetryForeground: true, message: expect.stringMatching(/创建后台服务进程.*service\.log.*--foreground/),
    });
  });

  it("reports an early application failure without disclosing stderr or retrying", async () => {
    const error = await launchBackground(root, "session", ["-e", "console.error('secret-token'); process.exit(7)"])
      .catch((cause) => cause);
    expect(error).toBeInstanceOf(BackgroundStartError);
    expect(error.canRetryForeground).toBe(false);
    expect(error.message).toMatch(/提前退出.*退出码 7.*service\.log/);
    expect(error.message).not.toContain("secret-token");
  });

  it("reaps a timed-out process and removes only its stale lock before a retry", async () => {
    vi.stubEnv("COLLECT_I18N_START_TIMEOUT_MS", "900");
    const file = serviceLockPath(root);
    const script = `
      const fs = require('node:fs');
      fs.writeFileSync('pid', String(process.pid));
      fs.writeFileSync(${JSON.stringify(file)}, JSON.stringify({ pid: process.pid, sessionId: 'session', token: 'mine' }));
      setTimeout(() => process.exit(1), 5000);
    `;
    await expect(launchBackground(root, "session", ["-e", script])).rejects.toMatchObject({
      canRetryForeground: true, message: expect.stringMatching(/启动超时.*900ms.*COLLECT_I18N_START_TIMEOUT_MS/),
    });
    expect(isPidAlive(Number(await readFile(join(root, "pid"), "utf8")))).toBe(false);
    expect(existsSync(file)).toBe(false);
  });

  it("does not delete another daemon's descriptor or retry on ownership conflict", async () => {
    const path = serviceDescriptorPath(root);
    await mkdir(dirname(path), { recursive: true });
    const owner = descriptor();
    await writeFile(path, JSON.stringify(owner));
    await removeDescriptorIfMatches(root, undefined);
    await removeDescriptorIfMatches(root, { ...owner, capability: "y".repeat(32), appUrl: "" });
    await expect(launchBackground(root, "session", ["-e", "setTimeout(() => {}, 5000)"])).rejects.toMatchObject({
      canRetryForeground: false, message: expect.stringContaining("另一个进程"),
    });
    expect(await readServiceDescriptor(root)).toEqual(owner);
  });

  it("requires a positive startup timeout", async () => {
    vi.stubEnv("COLLECT_I18N_START_TIMEOUT_MS", "NaN");
    await expect(launchBackground(root, "session", [])).rejects.toThrow("COLLECT_I18N_START_TIMEOUT_MS");
  });
});
