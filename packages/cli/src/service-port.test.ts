import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as vite from "vite";
import { ProjectConfigSchema } from "@collect-i18n/core";
import { BrowserCollector } from "@collect-i18n/runner";
import { collectI18nKeyPlugin, verifyExistingViteServer } from "@collect-i18n/vite-vue";
import { LocalService } from "./service.js";
import { StateStore } from "./store.js";

let projectRoot: string;
let state: string;
beforeEach(async () => {
  projectRoot = await mkdtemp(join(tmpdir(), "collect-vite-port-"));
  state = await mkdtemp(join(tmpdir(), "collect-vite-state-"));
  vi.stubEnv("COLLECT_I18N_STATE_DIR", state);
  vi.stubEnv("COLLECT_I18N_REUSE_SERVER", undefined);
  vi.stubEnv("COLLECT_I18N_SERVER_TOKEN", undefined);
  vi.stubEnv("COLLECT_I18N", undefined);
  vi.stubEnv("VITE_COLLECT_I18N", undefined);
  vi.spyOn(BrowserCollector.prototype, "start").mockResolvedValue(undefined);
  await writeFile(join(projectRoot, "index.html"), "<p>test app</p>");
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(projectRoot, { recursive: true, force: true });
  await rm(state, { recursive: true, force: true });
});

async function setup(baseUrl: string) {
  const config = ProjectConfigSchema.parse({ projectRoot, app: { baseUrl } });
  const store = await StateStore.open(projectRoot);
  const project = store.syncProject(projectRoot, config, {
    catalog: { keys: [], files: [], diagnostics: [] },
    source: { routeHints: [], actionHints: [], diagnostics: [], scannedFiles: [] },
    unusedKeys: [], unknownKeys: [],
  });
  const sessionId = store.createSession(project, baseUrl);
  return { service: new LocalService({ config, sessionId }), store, sessionId, config };
}

it("binds an isolated Vite port on collision and persists the actual origin", async () => {
  await symlink(fileURLToPath(new URL("../node_modules", import.meta.url)), join(projectRoot, "node_modules"), "junction");
  await writeFile(join(projectRoot, "vite.config.mjs"), "export default { server: { strictPort: true } }");
  const other = createServer((_, res) => res.end("other app"));
  await new Promise<void>((done) => other.listen(0, "127.0.0.1", done));
  const address = other.address();
  if (!address || typeof address === "string") throw new Error("missing test server address");
  const preferred = `http://127.0.0.1:${address.port}`;
  const { service, store, sessionId, config } = await setup(preferred);
  try {
    const { appUrl } = await service.start();
    expect(config.app.baseUrl).toBe(preferred);
    expect(appUrl).not.toBe(preferred);
    expect(store.session(sessionId)?.base_url).toBe(appUrl);
    expect(await (await fetch(appUrl)).text()).toContain("test app");
    await service.stop();
    expect(await (await fetch(preferred)).text()).toBe("other app");
  } finally {
    await service.stop();
    store.close();
    other.close();
  }
});

it("explicitly reuses only the same project's authenticated Marker server and leaves it running", async () => {
  const token = "a".repeat(32);
  vi.stubEnv("COLLECT_I18N_SERVER_TOKEN", token);
  vi.stubEnv("COLLECT_I18N_REUSE_SERVER", "1");
  const app = await vite.createServer({
    root: projectRoot, base: "/demo/", configFile: false, logLevel: "warn",
    server: { host: "127.0.0.1" },
    plugins: [collectI18nKeyPlugin({ projectRoot, i18nModule: "auto", runtimeImport: "/runtime.js" })],
  });
  await app.listen();
  const origin = new URL(app.resolvedUrls!.local[0]!).origin;
  const { service, store } = await setup(origin);
  try {
    await expect(verifyExistingViteServer(state, origin)).rejects.toThrow(/Key Marker/);
    vi.stubEnv("COLLECT_I18N_SERVER_TOKEN", "b".repeat(32));
    await expect(service.start()).rejects.toThrow(/Key Marker/);
    expect(BrowserCollector.prototype.start).not.toHaveBeenCalled();
    vi.stubEnv("COLLECT_I18N_SERVER_TOKEN", token);
    await expect(service.start()).resolves.toMatchObject({ appUrl: origin });
    await service.stop();
    await expect(verifyExistingViteServer(projectRoot, origin)).resolves.toBe("/demo/");
  } finally {
    await service.stop();
    store.close();
    await app.close();
  }
});

it("rejects untrusted servers before a browser is started without sending credentials or following redirects", async () => {
  vi.stubEnv("COLLECT_I18N_REUSE_SERVER", "1");
  const token = "c".repeat(32);
  vi.stubEnv("COLLECT_I18N_SERVER_TOKEN", token);
  const requests: Array<{ method?: string; headers: string }> = [];
  const other = createServer((req, res) => {
    requests.push({ method: req.method, headers: JSON.stringify(req.headers) });
    res.writeHead(302, { location: "/login" }).end();
  });
  await new Promise<void>((done) => other.listen(0, "127.0.0.1", done));
  const address = other.address();
  if (!address || typeof address === "string") throw new Error("missing test server address");
  const { service, store, config } = await setup(`http://127.0.0.1:${address.port}`);
  config.browser.cookies = [{ name: "user", value: "sensitive-cookie" }];
  try {
    await expect(service.start()).rejects.toThrow(/Key Marker/);
    expect(BrowserCollector.prototype.start).not.toHaveBeenCalled();
    expect(requests).toHaveLength(1);
    expect(requests[0]!.method).toBe("HEAD");
    expect(requests[0]!.headers).not.toContain(token);
    expect(requests[0]!.headers).not.toContain("sensitive-cookie");
    config.app.baseUrl = "https://example.org";
    await expect(service.start()).rejects.toThrow(/回环地址/);
  } finally {
    await service.stop();
    store.close();
    other.close();
  }
});
