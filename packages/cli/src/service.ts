import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from "node:http";
import { dirname, isAbsolute, join, normalize, relative, resolve } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { ViteDevServer } from "vite";
import { discoverLocaleFiles } from "@collect-i18n/analyzer";
import { collectI18nKeyPlugin, verifyExistingViteServer } from "@collect-i18n/vite-vue";
import { BrowserCollector, CollectorError, collectorErrorCode, isBrowserGoneError, parseTriggerPlan, type MockHit, type MockRule } from "@collect-i18n/runner";
import { htmlPathForWorkbook, importTranslationWorkbook } from "@collect-i18n/excel";
import type { ProjectConfig } from "@collect-i18n/core";
import { resolveBrowserSettings } from "./config.js";
import { hasInitialNavigation } from "./interactions.js";
import { privateDirectory, resolveStateRoot, sessionArtifacts } from "./state-root.js";
import { archivePlan, exportSessionFiles, refreshArtifacts } from "./artifacts.js";
import { preferredAgentRoute, StateStore, type StoredTask, type TaskStatus } from "./store.js";
import { acquireServiceLock, type AcquiredServiceLock } from "./service-lock.js";
import { createCollectorViteServer } from "./vite-cache.js";

/**
 * Structural task view shared by the deterministic passes. The sweep passes
 * only join by key path and mark by id, so they consume lightweight store
 * summaries instead of fully hydrated tasks.
 */
type TaskPoolEntry = Pick<StoredTask, "id" | "keyPath" | "status" | "chinese">;

function resolveProjectVite(projectRoot: string): string {
  return createRequire(resolve(projectRoot, "package.json")).resolve("vite");
}

function resolveRuntimeAssetPath(): string {
  try {
    return fileURLToPath(import.meta.resolve("@collect-i18n/runtime"));
  } catch {}
  try {
    return createRequire(import.meta.url).resolve("@collect-i18n/runtime");
  } catch {}
  return join(dirname(fileURLToPath(import.meta.url)), "runtime", "index.js");
}

interface ServiceOptions {
  config: ProjectConfig;
  sessionId: string;
  port?: number;
  studioDirectory?: string;
  capability?: string;
  onShutdownRequest?: () => void | Promise<void>;
}

const CAPABILITY_COOKIE_PREFIX = "collect_i18n_cap_";
const MAX_PAGE_SIZE = 500;
/**
 * Cap on per-key deterministic fallback attempts within one route visit.
 * Below-fold/virtualized rows that the batch paths cannot resolve are probed
 * individually with a short waitForKey at most this many times per route;
 * anything beyond stays pending for the next deterministic round instead of
 * flooding the Agent queue or grinding the window on per-key waits.
 */
const DETERMINISTIC_FALLBACK_BUDGET = 12;
const taskStatuses = new Set<TaskStatus>(["pending", "running", "captured", "needs_agent", "needs_manual", "failed", "skipped"]);

/**
 * F5: surface the structured collector error code in stored failure messages
 * (for example "[loading_overlay_persists] Loading overlay still covers ...")
 * so operators and downstream tooling can classify retries without parsing
 * prose. Plain errors keep their original message.
 */
function describeFailure(error: unknown): string {
  const code = collectorErrorCode(error);
  const message = error instanceof Error ? error.message : String(error);
  return code ? `[${code}] ${message}` : message;
}

class InvalidQueryParameterError extends Error {
  readonly code = "invalid_query_parameter";
}

function nonNegativeCursor(value: string | null, fallback: number): number {
  if (value === null) return fallback;
  if (!/^\d+$/.test(value)) throw new InvalidQueryParameterError("after must be a non-negative integer");
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) throw new InvalidQueryParameterError("after is outside the supported integer range");
  return parsed;
}

function pageLimit(value: string | null, fallback: number): number {
  if (value === null) return fallback;
  if (!/^\d+$/.test(value)) throw new InvalidQueryParameterError("limit must be a positive integer");
  const parsed = BigInt(value);
  if (parsed < 1n) throw new InvalidQueryParameterError("limit must be a positive integer");
  return parsed > BigInt(MAX_PAGE_SIZE) ? MAX_PAGE_SIZE : Number(parsed);
}

function statusFilter(value: string | null): TaskStatus[] | undefined {
  if (value === null || value === "") return undefined;
  const values = [...new Set(value.split(",").filter(Boolean))];
  if (!values.length || values.some((status) => !taskStatuses.has(status as TaskStatus))) {
    throw new InvalidQueryParameterError("status contains an unsupported task status");
  }
  return values as TaskStatus[];
}

function sendJson(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  response.end(JSON.stringify(value));
}

function safeEqual(left: string | undefined, right: string): boolean {
  if (!left) return false;
  const leftBytes = Buffer.from(left);
  const rightBytes = Buffer.from(right);
  return leftBytes.length === rightBytes.length && timingSafeEqual(leftBytes, rightBytes);
}

function cookieValue(request: IncomingMessage, name: string): string | undefined {
  for (const part of (request.headers.cookie ?? "").split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0 || part.slice(0, separator).trim() !== name) continue;
    try { return decodeURIComponent(part.slice(separator + 1).trim()); } catch { return undefined; }
  }
  return undefined;
}

function requestAuthorized(request: IncomingMessage, cookieName: string, capability: string, serviceUrl: string): boolean {
  const authorization = request.headers.authorization;
  if (authorization?.startsWith("Bearer ") && safeEqual(authorization.slice("Bearer ".length), capability)) return true;
  const explicit = request.headers["x-collect-i18n-capability"];
  if (typeof explicit === "string" && safeEqual(explicit, capability)) return true;
  if (!safeEqual(cookieValue(request, cookieName), capability)) return false;
  const origin = request.headers.origin;
  if (origin && origin !== new URL(serviceUrl).origin) return false;
  const fetchSite = request.headers["sec-fetch-site"];
  return fetchSite === undefined || fetchSite === "same-origin" || fetchSite === "none";
}

export function isPathInside(root: string, candidate: string): boolean {
  const value = relative(resolve(root), resolve(candidate));
  return value === "" || (!isAbsolute(value) && value !== ".." && !value.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`));
}

async function nearestExistingDirectory(path: string): Promise<string> {
  let current = path;
  for (;;) {
    try {
      const info = await stat(current);
      return info.isDirectory() ? current : dirname(current);
    } catch {
      const parent = dirname(current);
      if (parent === current) throw new Error(`无法解析路径：${path}`);
      current = parent;
    }
  }
}

export async function resolveStateFile(projectRoot: string, input: string, mustExist: boolean): Promise<string> {
  const stateRoot = resolve(projectRoot, ".collect-i18n");
  await mkdir(stateRoot, { recursive: true });
  const candidate = resolve(projectRoot, input);
  if (!isPathInside(stateRoot, candidate)) throw new Error("导入/导出文件必须位于项目 .collect-i18n 目录中");
  const realProjectRoot = await realpath(resolve(projectRoot));
  const realRoot = await realpath(stateRoot);
  if (!isPathInside(realProjectRoot, realRoot)) throw new Error("项目 .collect-i18n 目录不能指向项目外部");
  if (mustExist) {
    const realCandidate = await realpath(candidate);
    if (!isPathInside(realRoot, realCandidate)) throw new Error("导入文件不能通过符号链接离开项目 .collect-i18n 目录");
    return realCandidate;
  }
  const existingParent = await nearestExistingDirectory(dirname(candidate));
  const realParent = await realpath(existingParent);
  if (!isPathInside(realRoot, realParent)) throw new Error("导出文件不能通过符号链接离开项目 .collect-i18n 目录");
  try {
    const existingCandidate = await realpath(candidate);
    if (!isPathInside(realRoot, existingCandidate)) throw new Error("导出文件不能通过符号链接离开项目 .collect-i18n 目录");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return candidate;
}

async function bodyJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    if (chunks.reduce((sum, value) => sum + value.length, 0) > 2_000_000) throw new Error("Request body is too large");
  }
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
}

async function bodyBuffer(request: IncomingMessage, limit = 100 * 1024 * 1024): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of request) {
    const value = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    length += value.length;
    if (length > limit) throw new Error("Uploaded workbook is too large");
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

function contentType(file: string): string {
  if (file.endsWith(".js")) return "text/javascript; charset=utf-8";
  if (file.endsWith(".css")) return "text/css; charset=utf-8";
  if (file.endsWith(".svg")) return "image/svg+xml";
  if (file.endsWith(".png")) return "image/png";
  return "text/html; charset=utf-8";
}

function guidancePage(): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Collect I18n 工作台</title>
<style>
body{font-family:Inter,"Microsoft YaHei",sans-serif;margin:0;background:#f3f6fb;color:#172033}
.shell{max-width:560px;margin:72px auto;padding:0 24px}
.card{background:#fff;border:1px solid #dfe7f3;border-radius:16px;padding:32px;box-shadow:0 8px 30px #20365b12}
h1{margin:0 0 6px;font-size:20px}
p{margin:10px 0;line-height:1.6;color:#475467}
kbd{background:#101828;color:#d1e9ff;padding:3px 10px;border-radius:6px;font:600 13px ui-monospace,monospace}
.note{margin-top:20px;padding:14px 16px;background:#fff7ed;border:1px solid #fed7aa;border-radius:10px;color:#9a3412;font-size:13px;line-height:1.5}
</style>
</head>
<body>
<main class="shell">
  <div class="card">
    <h1>Collect I18n 工作台</h1>
    <p>这是本地采集服务的可视化工作台。直接访问该地址缺少有效的本地服务令牌，无法加载工作台。</p>
    <p>请通过 collect-i18n skill 或 CLI 启动时输出的 <b>studioUrl</b>（含令牌）打开，它会自动完成鉴权并跳转到工作台。</p>
    <p>如需重新获取该地址，在项目目录运行：</p>
    <p><kbd>collect-i18n start</kbd></p>
    <div class="note">本地服务令牌是会话密钥，请勿复制到提交、日志或共享文档中。</div>
  </div>
</main>
</body>
</html>`;
}

function fallbackStudio(sessionId: string): string {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Collect I18n</title><style>body{font-family:Inter,"Microsoft YaHei",sans-serif;margin:0;background:#f3f6fb;color:#172033}.shell{max-width:1100px;margin:48px auto;padding:0 24px}.card{background:white;border:1px solid #dfe7f3;border-radius:16px;padding:28px;box-shadow:0 8px 30px #20365b12}button{background:#2563eb;color:#fff;border:0;border-radius:8px;padding:10px 18px}pre{white-space:pre-wrap;background:#101828;color:#d1e9ff;padding:18px;border-radius:10px}</style></head><body><main class="shell"><h1>Collect I18n</h1><div class="card"><p>工作台资源尚未构建，核心服务已运行。</p><button onclick="load()">刷新会话</button><pre id="status">正在读取…</pre></div></main><script>const session=${JSON.stringify(sessionId)};async function load(){const r=await fetch('/api/status?session='+encodeURIComponent(session));document.getElementById('status').textContent=JSON.stringify(await r.json(),null,2)}load();setInterval(load,3000)</script></body></html>`;
}

export class LocalService {
  private readonly collectors = new Map<string, BrowserCollector>();
  private readonly downloads = new Map<string, ReturnType<typeof exportSessionFiles>>();
  private readonly capability: string;
  private readonly capabilityCookie: string;
  private vite?: ViteDevServer;
  private viteBase = "/";
  private boundAppUrl?: string;
  private get appUrl(): string {
    return this.boundAppUrl ?? this.options.config.app.baseUrl;
  }
  private get stateRoot(): string {
    return resolveStateRoot(this.options.config.projectRoot);
  }
  private store?: StateStore;
  private http?: ReturnType<typeof createHttpServer>;
  private serviceUrl?: string;
  private executionTail: Promise<void> = Promise.resolve();
  private manualGeneration = 0;
  private manualActive = false;
  // One-shot deterministic login per session for gated apps (R-login).
  private loginCompleted = false;
  private deterministicRunning = false;
  private stopping = false;
  private stopPromise?: Promise<void>;
  // Startup mutex: claimed before Vite boots so a concurrent start fails fast
  // with an actionable message instead of interrupting this service's
  // sessions or racing on the same project application.
  private serviceLock?: AcquiredServiceLock;

  constructor(private readonly options: ServiceOptions) {
    this.capability = options.capability ?? randomBytes(32).toString("base64url");
    this.capabilityCookie = `${CAPABILITY_COOKIE_PREFIX}${createHash("sha256").update(this.capability).digest("hex").slice(0, 16)}`;
  }

  async start(): Promise<{ serviceUrl: string; studioUrl: string; appUrl: string; capability: string }> {
    const { config } = this.options;
    if (!config.instrumentation.enabled) throw new Error("运行时采集要求 instrumentation.enabled=true");
    this.serviceLock = acquireServiceLock(config.projectRoot, this.options.sessionId);
    try {
      return await this.startLocked();
    } catch (error) {
      this.http?.close();
      await this.vite?.close().catch(() => undefined);
      this.store?.close();
      this.store = undefined;
      this.serviceLock.release();
      this.serviceLock = undefined;
      throw error;
    }
  }

  private async startApplication(): Promise<void> {
    const { config } = this.options;
    const appUrl = new URL(config.app.baseUrl);
    if (appUrl.hostname === "localhost") appUrl.hostname = "127.0.0.1";
    if (!["http:", "https:"].includes(appUrl.protocol) || !["127.0.0.1", "[::1]"].includes(appUrl.hostname)
      || appUrl.username || appUrl.password) {
      throw new Error("app.baseUrl 必须是本机 HTTP(S) 回环地址，且不能包含凭据");
    }
    if (process.env.COLLECT_I18N_REUSE_SERVER === "1") {
      this.viteBase = await verifyExistingViteServer(config.projectRoot, appUrl.origin);
      this.boundAppUrl = appUrl.origin;
      return;
    }

    process.env.COLLECT_I18N = "1";
    process.env.VITE_COLLECT_I18N = "1";
    const runtimeImport = `/@fs/${resolveRuntimeAssetPath().replaceAll("\\", "/")}`;
    const vite = (await import(pathToFileURL(resolveProjectVite(config.projectRoot)).href)) as typeof import("vite");
    this.vite = await createCollectorViteServer(vite, this.stateRoot, {
      root: config.projectRoot,
      logLevel: "warn",
      // Apps whose vite.config branches on --mode (mock servers, base paths)
      // need the same mode their dev script uses; read app.viteMode first,
      // falling back to COLLECT_I18N_VITE_MODE instead of Vite's default.
      mode: config.app.viteMode ?? (process.env.COLLECT_I18N_VITE_MODE || undefined),
      plugins: [collectI18nKeyPlugin({
        projectRoot: config.projectRoot,
        i18nModule: config.i18n.module,
        i18nExport: config.i18n.exportName,
        runtimeImport,
      })],
      server: {
        host: appUrl.hostname === "[::1]" ? "::1" : appUrl.hostname,
        port: Number(appUrl.port || 5173),
        // Never attach cookies to an arbitrary listener on the preferred port.
        // Vite retries EADDRINUSE by binding a new socket of its own.
        strictPort: false,
        open: false,
        // The in-project .collect-i18n folder only ever holds the config file
        // and one-shot export/import deliverables; ignoring it keeps the
        // project's own HMR from reacting to collection deliverables.
        watch: { ignored: ["**/.collect-i18n/**"] },
      },
    });
    // The project's own vite.config `base` (for example `/admin/`) decides where
    // routes live on the dev server; hash-history routers additionally need the
    // route behind a `#`. Capture both before the first navigation.
    this.viteBase = this.vite.config.base ?? "/";
    await this.vite.listen();
    const address = this.vite.httpServer?.address();
    if (!address || typeof address === "string" || !["127.0.0.1", "::1"].includes(address.address)) {
      throw new Error("无法确定采集服务实际绑定的本机回环地址");
    }
    const scheme = this.vite.config.server.https ? "https" : "http";
    const host = address.address === "::1" ? "[::1]" : address.address;
    this.boundAppUrl = new URL(`${scheme}://${host}:${address.port}`).origin;
    if (Number(appUrl.port || 5173) !== address.port) {
      console.warn(`[collect-i18n] 首选端口不可用，独立采集服务已改用 ${this.appUrl}`);
    }
  }

  private async startLocked(): Promise<{ serviceUrl: string; studioUrl: string; appUrl: string; capability: string }> {
    const { config } = this.options;
    await this.startApplication();
    this.store = await StateStore.open(config.projectRoot);
    const session = this.store.session(this.options.sessionId);
    if (!session || session.status !== "running") throw new Error(`采集会话不可启动：${this.options.sessionId}`);
    refreshArtifacts(this.store, this.options.sessionId);

    this.http = createHttpServer((request, response) => {
      void this.route(request, response).catch((error) => {
        if (error instanceof CollectorError && error.details.failedStep) {
          const { failedStep, mockHits, requests } = error.details;
          sendJson(response, 422, { ok: false, error: {
            code: error.code, message: describeFailure(error), details: { failedStep, mockHits, requests },
          } });
        } else {
          sendJson(response, 500, { ok: false, error: { code: "service_error", message: error instanceof Error ? error.message : String(error) } });
        }
      });
    });
    await new Promise<void>((done, reject) => {
      this.http!.once("error", reject);
      this.http!.listen(this.options.port ?? 0, "127.0.0.1", () => done());
    });
    const address = this.http.address();
    if (!address || typeof address === "string") throw new Error("Unable to determine service port");
    this.serviceUrl = `http://127.0.0.1:${address.port}`;
    this.store.updateService(this.options.sessionId, this.serviceUrl, this.appUrl);
    void this.runDeterministicQueue(this.options.sessionId).catch((error) => {
      // The background queue is best-effort. A navigation/compiler failure must
      // never take down the Studio/API that the Agent and human fallback use.
      console.error("[collect-i18n] deterministic queue failed", error);
    });
    const studioUrl = new URL("/auth", this.serviceUrl);
    studioUrl.searchParams.set("capability", this.capability);
    return { serviceUrl: this.serviceUrl, studioUrl: studioUrl.toString(), appUrl: this.appUrl, capability: this.capability };
  }

  async stop(): Promise<void> {
    if (this.stopPromise) return this.stopPromise;
    this.stopping = true;
    this.manualGeneration += 1;
    this.manualActive = false;
    this.stopPromise = (async () => {
      // Closing collectors first cancels any in-flight Playwright wait. The
      // serialized queue is then allowed to settle before SQLite is closed.
      for (const collector of this.collectors.values()) await collector.close().catch(() => undefined);
      this.collectors.clear();
      await this.executionTail.catch(() => undefined);
      for (const collector of this.collectors.values()) await collector.close().catch(() => undefined);
      this.collectors.clear();
      await this.vite?.close().catch(() => undefined);
      if (this.store) {
        try {
          this.store.closeSession(this.options.sessionId, "stopped");
          refreshArtifacts(this.store, this.options.sessionId);
        }
        catch (error) { console.error("[collect-i18n] failed to finalize session state", error); }
        finally { this.store.close(); this.store = undefined; }
      }
      if (this.http) {
        const server = this.http;
        this.http = undefined;
        await new Promise<void>((done) => {
          server.close(() => done());
          server.closeIdleConnections?.();
        });
      }
      // Release the startup mutex last so a concurrent start cannot slip in
      // while the old service still owns the app port.
      this.serviceLock?.release();
      this.serviceLock = undefined;
    })();
    return this.stopPromise;
  }

  private async collector(sessionId: string): Promise<BrowserCollector> {
    if (sessionId !== this.options.sessionId) throw new Error(`服务不管理该采集会话：${sessionId}`);
    const existing = this.collectors.get(sessionId);
    if (existing) {
      // A crashed browser silently poisons the cached collector; heal it
      // before handing it out so one dead tab cannot wedge the session.
      await existing.ensureHealthy();
      return existing;
    }
    const { config } = this.options;
    const session = this.store?.session(sessionId);
    const routerMode = session
      ? this.store!.projectRouterMode(String(session.project_id ?? ""))
      : undefined;
    const languageSettings = this.store!.sessionLocaleSettings(sessionId);
    const browser = await resolveBrowserSettings(config, languageSettings);
    const collector = new BrowserCollector({
      sweep: browser.sweep,
      baseUrl: this.appUrl,
      viteBase: this.viteBase,
      hashRouter: routerMode === "hash",
      // Evidence screenshots are high-frequency writes: keep them in the
      // external state root so the project's own watcher never sees them.
      artifactDir: privateDirectory(this.stateRoot, sessionArtifacts(this.stateRoot, sessionId).evidenceDir),
      // Keep a versioned persistent profile so cookies survive sessions while
      // avoiding legacy/corrupted layouts created by pre-release collectors.
      // Login-gated apps instead get a fresh profile per session: a leftover
      // auth token would redirect the login route and hide the login form's
      // own i18n keys from the deterministic pass. Explicit language settings
      // also need isolation so localStorage cannot leak into a later run.
      userDataDir: browser.login || languageSettings
        ? join(this.stateRoot, "browser-profile", browser.login ? "v1-login" : "v1-locale", sessionId)
        : join(this.stateRoot, "browser-profile", "v1"),
      defaultTimeoutMs: browser.timeoutMs,
      viewport: browser.viewport,
      locale: browser.locale,
      localeStorage: browser.localeStorage,
      sourceTexts: config.locales.source === "zh-cn" ? this.store!.captureSourceTexts(sessionId) : undefined,
      cookies: browser.cookies,
      // Re-injected before every navigation so the app cannot switch away
      // from the source locale after the profile was first provisioned.
      localeCookie: browser.localeCookie,
      channel: browser.channel,
      extraLoadingSelectors: browser.loadingSelectors,
      loadingCropMarginPx: browser.loadingCropMarginPx,
      loadingClearWaitMs: browser.loadingClearWaitMs,
      // browser.controls: append-only interaction-layer hints so custom
      // component libraries work without engine changes.
      extraDropdownOptionSelectors: browser.controls?.dropdownOptionSelector?.split(","),
      extraDialogSelectors: browser.controls?.dialogSelector?.split(","),
      extraToastHostSelectors: browser.controls?.toastHostSelector?.split(","),
    });
    await collector.start();
    if (this.stopping) {
      await collector.close().catch(() => undefined);
      throw new Error("采集服务正在停止");
    }
    this.collectors.set(sessionId, collector);
    return collector;
  }

  private invalidateCollector(sessionId: string): void {
    const existing = this.collectors.get(sessionId);
    if (existing) void existing.close().catch(() => undefined);
    this.collectors.delete(sessionId);
  }

  /**
   * Run a browser-bound operation with one automatic retry after a browser
   * process crash. Trigger plans are deterministic replays, so retrying the
   * same operation against a freshly relaunched browser is safe.
   */
  private async withBrowser<T>(
    sessionId: string,
    operation: (collector: BrowserCollector) => Promise<T>,
    retries = 1,
  ): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        const collector = await this.collector(sessionId);
        return await operation(collector);
      } catch (error) {
        if (!isBrowserGoneError(error) || attempt >= retries) throw error;
        this.invalidateCollector(sessionId);
      }
    }
  }

  private async exclusive<T>(operation: () => Promise<T>): Promise<T> {
    if (this.stopping) throw new Error("采集服务正在停止");
    const previous = this.executionTail;
    let release!: () => void;
    this.executionTail = new Promise<void>((done) => { release = done; });
    await previous;
    try {
      if (this.stopping) throw new Error("采集服务正在停止");
      return await operation();
    }
    finally { release(); }
  }

  private cancelManual(): void {
    this.manualGeneration += 1;
    this.manualActive = false;
  }

  /**
   * Re-launch the deterministic queue for an already-running session.
   * Idempotent while the queue is active (`runDeterministicQueue` guards
   * itself); failures land in the service log, never in the HTTP response.
   */
  private kickDeterministicQueue(sessionId: string): void {
    if (sessionId !== this.options.sessionId) throw new Error(`服务不管理该采集会话：${sessionId}`);
    void this.runDeterministicQueue(sessionId).catch((error) => {
      console.error("[collect-i18n] deterministic queue resume failed", error);
    });
  }

  private reliableRoute(task: import("./store.js").StoredTask): string | undefined {
    const hinted = task.routeHints
      .filter((hint): hint is { path: string; confidence: number } =>
        typeof hint === "object" && hint !== null &&
        "path" in hint && typeof hint.path === "string" &&
        "confidence" in hint && Number(hint.confidence) >= 0.8,
      )
      .sort((left, right) => Number(right.confidence) - Number(left.confidence))[0]?.path;
    if (hinted) return hinted;
    return "/";
  }

  private async runDeterministicQueue(sessionId: string): Promise<void> {
    if (this.deterministicRunning || this.stopping || this.manualActive) return;
    this.deterministicRunning = true;
    const store = this.store!;
    try {
      let collector: BrowserCollector | undefined;
      try {
        collector = await this.exclusive(async () => this.collector(sessionId));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        for (const task of store.listTaskSummaries(sessionId, ["pending"])) {
          store.markTask(task.id, "failed", `Collector startup failed: ${message}`, ["pending"]);
        }
        console.error("[collect-i18n] collector startup failed", error);
        return;
      }
      // R-login: gated apps authenticate here, AFTER the login route has had
      // its deterministic pass — the login form itself carries many i18n keys
      // (placeholders, buttons, agreement text) that are only renderable
      // while unauthenticated. One attempt per session; a failure demotes the
      // pending tasks to the agent queue (with the reason) instead of failing
      // the whole run, so an Agent or a reviewer can retry the login flow.
      const login = this.options.config.browser.login;
      if (login && !this.loginCompleted) {
        this.loginCompleted = true;
        try {
          await this.captureDeterministicRoute(sessionId, collector, login.path ?? "/login", []);
        } catch (error) {
          console.error("[collect-i18n] login-route capture failed", error);
        }
        try {
          await collector.performLogin(login);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          for (const task of store.listTaskSummaries(sessionId, ["pending"])) {
            store.markTask(task.id, "needs_agent", `登录引导失败：${message}`, ["pending"]);
          }
          console.error("[collect-i18n] login bootstrap failed; pending keys demoted to the agent queue", error);
        }
      }
      const session = typeof store.session === "function" ? store.session(sessionId) : undefined;
      const projectId = session ? String(session.project_id ?? "") : "";
      const discoveredRoutes = projectId && typeof store.projectDiscoveredRoutes === "function"
        ? store.projectDiscoveredRoutes(projectId)
        : [];
      const loginRoutePath = login?.path ?? "/login";
      // A scoped run with exact route hints need not visit unrelated pages.
      // For unknown keys, probe the remaining discovered routes once.
      const waiting = discoveredRoutes.length ? store.listAllTasks(sessionId, ["pending"]) : [];
      const scheduled = new Set(waiting.map(task => this.reliableRoute(task)));
      const unassigned = new Set(waiting.filter(task => !task.routeHints.length).map(task => task.id));
      const extraRoutes = unassigned.size
        ? discoveredRoutes.filter(candidate => !scheduled.has(candidate) && (!login || candidate !== loginRoutePath))
        : [];
      if (extraRoutes.length > 0 && store.listTaskSummaries(sessionId, ["pending"]).length > 0) {
        for (const extraRoute of extraRoutes) {
          if (this.manualActive || this.stopping) break;
          const remaining = store.listTaskSummaries(sessionId, ["pending"]).filter(task => unassigned.has(task.id));
          if (!remaining.length) break;
          try {
            await this.exclusive(() => this.withBrowser(sessionId, async (activeCollector) => {
              await this.captureDeterministicRoute(sessionId, activeCollector, extraRoute, [], remaining);
            }));
          } catch (error) {
            if (this.stopping) break;
            console.error(`[collect-i18n] deterministic discovered route ${extraRoute} failed`, error);
          }
        }
      }
      // Routes visited in this queue run that produced zero new evidence are
      // skipped on later rounds (rare: mostly budget-deferred keys); a full
      // zero-progress sweep stops the loop defensively.
      const zeroYieldRoutes = new Set<string>();
      let sweepCaptured = 0;
      for (;;) {
        if (this.manualActive) break;
        // Group the full queue by route, using the cursor-paginated listing instead of
        // the interactive LIMIT caps, which silently dropped the tail beyond
        // 500 pending keys on large projects.
        const pending = store.listAllTasks(sessionId, ["pending"]);
        if (pending.length === 0) break;
        // R1: visit routes by pending density instead of the alphabetical
        // key_path order so the window budget is spent on routes with the
        // most remaining keys. Sparse routes sort last and every round
        // re-picks the currently densest route. Routes that produced zero
        // new evidence are skipped on the next round; only when every
        // remaining route is skipped is the whole set revisited, and a
        // complete zero-progress sweep stops the queue (budget-deferred
        // keys stay pending and surface as deterministic_continue).
        const noRoute: Array<import("./store.js").StoredTask> = [];
        const groups = new Map<string, Array<import("./store.js").StoredTask>>();
        for (const task of pending) {
          const route = this.reliableRoute(task);
          if (!route) { noRoute.push(task); continue; }
          const list = groups.get(route) ?? [];
          list.push(task);
          groups.set(route, list);
        }
        for (const task of noRoute) {
          store.markTask(task.id, "needs_agent", "No high-confidence route is available", ["pending"]);
        }
        if (groups.size === 0) break;
        const entries = [...groups.entries()]
          .sort((left, right) => right[1].length - left[1].length || left[0].localeCompare(right[0]));
        const fresh = entries.filter(([candidate]) => !zeroYieldRoutes.has(candidate));
        let route: string;
        let group: Array<import("./store.js").StoredTask>;
        if (fresh.length > 0) {
          [route, group] = fresh[0]!;
        } else {
          // Every remaining route yielded zero on its last visit. A sweep
          // that itself produced nothing terminates: nothing will change by
          // revisiting, so leave deferred keys pending for the next round.
          if (sweepCaptured === 0) break;
          sweepCaptured = 0;
          zeroYieldRoutes.clear();
          [route, group] = entries[0]!;
        }
        try {
          await this.exclusive(() => this.withBrowser(sessionId, async (collector) => {
            const newlyCaptured = await this.captureDeterministicRoute(sessionId, collector, route, group);
            sweepCaptured += newlyCaptured;
            if (newlyCaptured === 0) zeroYieldRoutes.add(route);
          }));
        } catch (error) {
          const message = describeFailure(error);
          for (const task of group.filter((candidate) => candidate.status === "pending" || candidate.status === "running")) {
            // The CLI auto-drive can write concurrently; the guard keeps this
            // demotion from clobbering a task another writer already moved.
            store.markTask(
              task.id,
              this.stopping ? "pending" : "needs_agent",
              this.stopping ? "Deterministic capture was interrupted" : `Route ${route} failed: ${message}`,
              ["pending", "running"],
            );
          }
          if (this.stopping) break;
          console.error(`[collect-i18n] deterministic route ${route} failed`, error);
        }
      }
    } finally { this.deterministicRunning = false; }
  }

  /**
   * Deterministic capture of one route visit: open once, inspect the settled
   * runtime, batch-resolve and screenshot every mounted group/opportunistic
   * key (R2), then run a bounded scroll pass that brings lazily rendered and
   * virtualized content into view for another batch (R3). Only keys neither
   * batch path resolved fall back to the per-key waitForKey + capture path.
   */
  private async captureDeterministicRoute(
    sessionId: string,
    collector: BrowserCollector,
    route: string,
    group: readonly TaskPoolEntry[],
    // Keys without reliable hints are goals on discovered routes. Never
    // demote them here, since their actual route may still be ahead.
    exploratoryGoals: readonly TaskPoolEntry[] = [],
  ): Promise<number> {
    const store = this.store!;
    let newlyCaptured = 0;
    collector.setMockRules([]);
    await collector.open(route);
    const inspection = await collector.inspectRuntimeSettled(2_000);
    const mountedKeys = new Set(this.inspectionMountedKeys(inspection));
    const groupIds = new Set(group.map((task) => task.id));
    // needs_manual joins the pool: dynamic-prefix keys created as manual can
    // be promoted automatically the moment their full instance actually
    // mounts (runtime-observed), and dead keys simply never mount.
    // Summaries keep this pool complete for projects with thousands of
    // unresolved keys; the default listTasks LIMIT would silently drop the
    // key_path tail and lose their automatic captures.
    const opportunistic = store.listTaskSummaries(sessionId, ["pending", "needs_agent", "needs_manual"]).filter(
      (task) => !groupIds.has(task.id) && mountedKeys.has(task.keyPath),
    );
    const candidates = [...group, ...opportunistic];
    const handledKeys = new Set<string>();
    // R2: one batched resolution + screenshot pass replaces per-key
    // waitForKey + capture for every mounted key.
    const mountedCandidates = candidates.filter((task) => mountedKeys.has(task.keyPath));
    const batchResults = mountedCandidates.length > 0
      ? await collector.captureDeterministicBatch(mountedCandidates.map((task) => task.keyPath))
      : [];
    const batchByKey = new Map(batchResults.map((result) => [result.key, result]));
    for (const task of candidates) {
      if (this.manualActive) break;
      const result = batchByKey.get(task.keyPath);
      if (result?.evidence) {
        handledKeys.add(task.keyPath);
        try { store.addEvidence(task.id, result.evidence); newlyCaptured += 1; }
        catch (error) { if (groupIds.has(task.id)) store.markTask(task.id, "needs_agent", describeFailure(error), ["pending", "running"]); }
        continue;
      }
      if (result?.rejected) {
        handledKeys.add(task.keyPath);
        if (groupIds.has(task.id)) store.markTask(task.id, "needs_agent", result.rejected, ["pending", "running"]);
        continue;
      }
      // Resolved later by the scroll pass or the per-key fallback.
    }
    // R3: bounded scroll pass; lazy/virtualized content mounts below the
    // fold. Only run when a candidate is still unhandled (never mounted or
    // mounted but not resolvable in the batch), so fully captured routes pay
    // no scroll overhead.
    if (candidates.some((task) => !handledKeys.has(task.keyPath))) {
      newlyCaptured += await this.captureScrolledVisible(sessionId, collector, group, handledKeys);
    }
    // R7: bounded widget sweep; paginated tables and collapsed trees keep
    // row/child keys out of the DOM until clicked. Same contract as the
    // scroll pass — only run while candidates remain unhandled.
    const sweepEnabled = this.options.config.browser.sweep?.enabled !== false;
    if (sweepEnabled && candidates.some((task) => !handledKeys.has(task.keyPath))) {
      newlyCaptured += await this.captureWidgetSweptVisible(sessionId, collector, group, handledKeys);
    }
    // R8: explore nested surfaces and capture each state before leaving it.
    const interactionSweepEnabled = this.options.config.browser.sweep?.interactionEnabled !== false;
    const goals = group.length ? group : exploratoryGoals;
    if (sweepEnabled && interactionSweepEnabled && goals.some((task) => !handledKeys.has(task.keyPath))) {
      newlyCaptured += await this.captureInteractionSweptVisible(sessionId, collector, group, handledKeys, goals);
    }
    // Final pass: keys the batches never resolved. The per-key fallback is
    // a short waitForKey (1-2s) cadence bounded per visit: a route with
    // hundreds of below-fold rows must not grind the window on individual
    // waits. Keys still mounted get the fallback; keys that never mounted
    // after scrolling belong to the Agent queue; keys beyond the budget
    // stay pending for the next deterministic round.
    let fallbackRemaining = DETERMINISTIC_FALLBACK_BUDGET;
    for (const task of candidates) {
      if (this.manualActive) break;
      if (handledKeys.has(task.keyPath)) continue;
      if (!mountedKeys.has(task.keyPath)) {
        if (groupIds.has(task.id)) {
          store.markTask(task.id, "needs_agent", `Key is not mounted in the initial state of route ${route}`, ["pending", "running"]);
        }
        continue;
      }
      if (fallbackRemaining <= 0) {
        // Budget exhausted: keep the keys pending so the next deterministic
        // round (or a longer window) can retry them instead of flooding the
        // Agent queue with row keys.
        if (groupIds.has(task.id)) {
          store.markTask(task.id, "pending", `Route ${route} exceeded the per-visit fallback budget ${DETERMINISTIC_FALLBACK_BUDGET}`, ["pending"]);
        }
        continue;
      }
      fallbackRemaining -= 1;
      store.markTask(task.id, "running", undefined, ["pending"]);
      try {
        const target = await collector.waitForKey(task.keyPath, 1_500);
        const evidence = await collector.capture(target, "deterministic");
        store.addEvidence(task.id, evidence);
        newlyCaptured += 1;
      } catch (error) {
        if (this.stopping) {
          store.markTask(task.id, "pending", "Deterministic capture was interrupted", ["running"]);
          break;
        }
        store.markTask(task.id, "needs_agent", describeFailure(error), ["running"]);
      }
    }
    return newlyCaptured;
  }

  private inspectionMountedKeys(inspection: {
    snapshots: Array<{ key?: string; connected?: unknown; rect?: { width: number; height: number } | null }>;
  }): Set<string> {
    return new Set(
      inspection.snapshots
        .filter((snapshot) =>
          snapshot.key &&
          snapshot.connected !== false &&
          Boolean(snapshot.rect && snapshot.rect.width > 0 && snapshot.rect.height > 0),
        )
        .map((snapshot) => snapshot.key!),
    );
  }

  /**
   * Shared tail of the deterministic sweep passes (R3 scroll / R7 widget /
   * R8 interaction): filter the unresolved pool to keys visible right now,
   * batch-resolve and screenshot them, and record the outcome. The passes
   * differ only in HOW they surface keys (scroll / widget clicks / single
   * interaction steps) and WHEN they give up — those parts stay per-pass.
   * Returns the newly captured count, how many candidates the filter found,
   * and whether a manual takeover interrupted the batch (the caller must
   * return immediately).
   */
  private async captureVisibleSummaries(
    sessionId: string,
    collector: BrowserCollector,
    group: readonly TaskPoolEntry[],
    handledKeys: Set<string>,
    visibleKeys: Set<string>,
    transient = false,
  ): Promise<{ captured: number; candidates: number; aborted: boolean }> {
    const store = this.store!;
    const groupIds = new Set(group.map((task) => task.id));
    const notYetHandled = store.listTaskSummaries(sessionId, ["pending", "needs_agent", "needs_manual"])
      .filter((task) => !handledKeys.has(task.keyPath) && visibleKeys.has(task.keyPath));
    let captured = 0;
    if (notYetHandled.length === 0) return { captured, candidates: 0, aborted: false };
    const results = await collector.captureDeterministicBatch(notYetHandled.map((task) => task.keyPath));
    const byKey = new Map(results.map((result) => [result.key, result]));
    for (const task of notYetHandled) {
      if (this.manualActive) return { captured, candidates: notYetHandled.length, aborted: true };
      const result = byKey.get(task.keyPath);
      if (!result) continue;
      // A moving marker can still settle after the interaction. Keep it eligible
      // for the regular pass if the intermediate frame failed validation.
      if (transient && !result.evidence) continue;
      handledKeys.add(task.keyPath);
      if (result.evidence) {
        try { store.addEvidence(task.id, result.evidence); captured += 1; }
        catch (error) { if (groupIds.has(task.id)) store.markTask(task.id, "needs_agent", describeFailure(error), ["pending", "running"]); }
      } else if (result.rejected) {
        if (groupIds.has(task.id)) store.markTask(task.id, "needs_agent", result.rejected, ["pending", "running"]);
      }
    }
    return { captured, candidates: notYetHandled.length, aborted: false };
  }

  /**
   * R3: bounded viewport-stepping scroll pass for a visited route. Each step
   * scrolls down, re-inspects the settled runtime and batch-captures newly
   * visible pending/needs_agent keys, so virtualized and lazily rendered
   * rows that only mount below the fold get deterministic evidence instead
   * of sinking into the Agent queue.
   */
  private async captureScrolledVisible(
    sessionId: string,
    collector: BrowserCollector,
    group: readonly TaskPoolEntry[],
    handledKeys: Set<string>,
  ): Promise<number> {
    // 12 bounded steps with an early exit once a full step surfaces neither
    // newly visible keys nor new evidence: enough to walk long virtualized
    // tables row-page by row-page without burning the whole window.
    const maxSteps = 12;
    let newlyCaptured = 0;
    for (let step = 1; step <= maxSteps; step += 1) {
      if (this.manualActive) return newlyCaptured;
      await collector.scrollForCapture(step, maxSteps);
      const visibleNow = new Set(this.inspectionMountedKeys(await collector.inspectRuntimeSettled(1_000, 1_500, 300)));
      const outcome = await this.captureVisibleSummaries(sessionId, collector, group, handledKeys, visibleNow);
      newlyCaptured += outcome.captured;
      if (outcome.aborted) return newlyCaptured;
      // Stability check: nothing new visible and nothing captured on this
      // step means further scrolling is unlikely to surface more keys.
      if (outcome.candidates === 0 && step > 2) break;
    }
    return newlyCaptured;
  }

  /**
   * R7: bounded widget-sweep pass for a visited route. Each round clicks a
   * bounded batch of client-side widgets (tree expands, pagination next),
   * waits for the loading mask to clear, re-inspects the settled runtime
   * and batch-captures newly visible pending/needs_agent keys. The loop
   * ends when a round advances nothing or the round cap is reached, so a
   * fully swept route pays one probe and no more.
   */
  private async captureWidgetSweptVisible(
    sessionId: string,
    collector: BrowserCollector,
    group: readonly TaskPoolEntry[],
    handledKeys: Set<string>,
  ): Promise<number> {
    const maxRounds = 8;
    let newlyCaptured = 0;
    for (let round = 1; round <= maxRounds; round += 1) {
      if (this.manualActive) return newlyCaptured;
      const sweepCfg = this.options.config.browser.sweep;
      const sweepOutcome = await collector.widgetSweepForCapture(6, sweepCfg
        ? {
            treeExpand: sweepCfg.treeExpandSelector,
            paginationNext: sweepCfg.paginationNextSelector,
            deepWidget: sweepCfg.deepWidgetSelector,
            closePopper: sweepCfg.closePopperSelector,
          }
        : {});
      const visibleNow = new Set(this.inspectionMountedKeys(await collector.inspectRuntimeSettled(1_000, 1_500, 300)));
      const outcome = await this.captureVisibleSummaries(sessionId, collector, group, handledKeys, visibleNow);
      newlyCaptured += outcome.captured;
      if (outcome.aborted) return newlyCaptured;
      // The sweep marks clicked widgets, so a round that surfaces nothing and
      // reports "exhausted" can never advance again on this route.
      if (outcome.candidates === 0 && sweepOutcome === "exhausted") break;
    }
    return newlyCaptured;
  }

  /** An intermediate step may reveal a control without any new translations.
   * Bound the whole walk, not the number of consecutive untranslated steps. */
  private async captureInteractionSweptVisible(
    sessionId: string,
    collector: BrowserCollector,
    group: readonly TaskPoolEntry[],
    handledKeys: Set<string>,
    goals: readonly TaskPoolEntry[],
  ): Promise<number> {
    const maxRounds = this.options.config.browser.sweep?.maxInteractions ?? 16;
    let newlyCaptured = 0;
    const captureTransient = async () => {
      if (this.manualActive || this.stopping) return;
      const visible = this.inspectionMountedKeys(await collector.inspectRuntime(2_000, false));
      if (this.manualActive || this.stopping) return;
      const outcome = await this.captureVisibleSummaries(sessionId, collector, group, handledKeys, new Set(visible), true);
      newlyCaptured += outcome.captured;
    };
    for (let round = 0; round < maxRounds; round++) {
      if (this.manualActive || this.stopping || goals.every(task => handledKeys.has(task.keyPath))) break;
      if (!await collector.interactionSweepStep(undefined, captureTransient)) break;
      const visible = this.inspectionMountedKeys(await collector.inspectRuntimeSettled(2_000, 1_200, 250));
      if (this.manualActive || this.stopping) break;
      const outcome = await this.captureVisibleSummaries(sessionId, collector, group, handledKeys, new Set(visible));
      newlyCaptured += outcome.captured;
      if (outcome.aborted) break;
    }
    return newlyCaptured;
  }

  /** Execute one bounded Agent TriggerPlan and capture checkpoint + primary Key evidence. */
  private async executeAgent(taskId: string, planValue: unknown): Promise<Record<string, unknown>> {
    const store = this.store!;
    const task = store.task(taskId);
    if (!task) throw new Error(`任务不存在：${taskId}`);
    if (task.sessionId !== this.options.sessionId) throw new Error("任务不属于当前服务");
    const plan = parseTriggerPlan(planValue);
    if (plan.targetKey !== task.keyPath) throw new Error(`计划目标 ${plan.targetKey} 与任务 ${task.keyPath} 不一致`);
    archivePlan(store, task.sessionId, plan);
    this.cancelManual();
    store.submitPlan(taskId, plan);
    const additionalEvidence: Array<{ taskId: string; keyPath: string; evidenceId: string }> = [];
    try {
      const { evidence, evidenceId } = await this.exclusive(() => this.withBrowser(task.sessionId, async (collector) => {
        const captureCheckpoint = async (finishBy?: number, mockHits?: MockHit[]) => {
          additionalEvidence.push(...await this.captureVisibleBatch(
            task.sessionId,
            task.keyPath,
            "agent",
            () => true,
            collector,
            mockHits,
            finishBy,
          ).catch(error => {
            console.error("[collect-i18n] additional capture failed", describeFailure(error));
            return [];
          }));
        };
        const evidence = await collector.executePlan(plan, "agent", captureCheckpoint);
        const evidenceId = store.addEvidence(taskId, evidence);
        await captureCheckpoint(undefined, evidence.mockHits);
        return { evidence, evidenceId };
      }, 0));
      this.recordRouteCapture(task.sessionId, task.keyPath, 1 + additionalEvidence.length);
      return { taskId, evidenceId, evidence, additionalEvidence };
    } catch (error) {
      const next = task.attempts >= 1 ? "needs_manual" : "needs_agent";
      const failure = describeFailure(error);
      store.markTask(taskId, next, failure, ["running"]);
      // Failed plans are the strongest saturation signal: count partial
      // checkpoint captures so a consistently low-yield route is skipped
      // instead of grinding every anchor on it to needs_manual.
      this.recordRouteCapture(task.sessionId, task.keyPath, additionalEvidence.length);
      if (error instanceof CollectorError && error.details.failedStep) throw error;
      throw new Error(failure);
    } finally {
      this.kickDeterministicQueue(task.sessionId);
    }
  }

  private recordRouteCapture(sessionId: string, primaryKey: string, newCaptured: number): void {
    const store = this.store!;
    const task = store.taskByKey(sessionId, primaryKey);
    const route = task ? preferredAgentRoute(task) : undefined;
    if (!route) return;
    store.recordRouteCapture(sessionId, route, newCaptured);
  }

  private async captureVisibleBatch(
    sessionId: string,
    primaryKey: string,
    source: "agent" | "manual",
    shouldContinue: () => boolean = () => true,
    collectorOverride?: BrowserCollector,
    mockHits?: MockHit[],
    finishBy?: number,
  ): Promise<Array<{ taskId: string; keyPath: string; evidenceId: string }>> {
    const store = this.store!;
    const collector = collectorOverride ?? await this.collector(sessionId);
    const inspection = await collector.inspectRuntime(2_000, false);
    const eligibleKeys = new Set(
      inspection.snapshots
        .filter((snapshot) =>
          snapshot.key &&
          snapshot.key !== primaryKey &&
          snapshot.connected !== false &&
          Boolean(snapshot.rect && snapshot.rect.width > 0 && snapshot.rect.height > 0),
        )
        .map((snapshot) => snapshot.key!),
    );
    if (eligibleKeys.size === 0) return [];

    const pendingByKey = new Map(
      store
        // Lightweight + cursor-paginated: the batch checkpoint pool must cover
        // queues beyond any interactive row cap.
        .listTaskSummaries(sessionId, ["pending", "needs_agent", "needs_manual"])
        .map((task) => [task.keyPath, task]),
    );
    const batchKeys = [...eligibleKeys].filter((key) => pendingByKey.has(key)).slice(0, 250);
    if (batchKeys.length === 0) return [];

    const captured: Array<{ taskId: string; keyPath: string; evidenceId: string }> = [];
    // One batched visibility confirmation replaces the previous per-key
    // waitForKey polling loop, then each key is screenshotted individually.
    const collected = await collector.captureBatch(batchKeys, source, finishBy);
    for (const { key, evidence } of collected) {
      if (!shouldContinue()) break;
      const task = pendingByKey.get(key);
      if (!task) continue;
      try {
        // The final batch shares the verified scenario, even after the
        // plan removed its interceptors. Keep this provenance on each sibling.
        const evidenceId = store.addEvidence(task.id, mockHits ? { ...evidence, mockHits } : evidence);
        captured.push({ taskId: task.id, keyPath: key, evidenceId });
      } catch {
        // A key may animate away mid-batch; keep the rest.
      }
    }
    return captured;
  }

  /** Capture the current live page without opening Studio or reloading a dialog. */
  private async captureManual(sessionId: string, keyPath: string, planValue?: unknown): Promise<Record<string, unknown>> {
    if (sessionId !== this.options.sessionId) throw new Error("会话不属于当前服务");
    const store = this.store!;
    const task = store.taskByKey(sessionId, keyPath);
    if (!task) throw new Error(`会话中不存在词条：${keyPath}`);
    const plan = planValue === undefined ? undefined : parseTriggerPlan(planValue);
    if (plan && plan.targetKey !== keyPath) throw new Error("计划目标与手动采集词条不一致");
    if (task.status === "captured") return { taskId: task.id, keyPath, captured: true, reused: true };
    if (plan) archivePlan(store, sessionId, plan);
    store.startManual(task.id);
    const generation = ++this.manualGeneration;
    this.manualActive = true;
    try {
      return await this.exclusive(() => this.withBrowser(sessionId, async (collector) => {
        if (generation !== this.manualGeneration) throw new Error("手动采集已切换到其他任务");
        let manualPlan = plan;
        if (!plan || !hasInitialNavigation(plan)) {
          if (collector.isBlank()) {
            const route = preferredAgentRoute(task) ?? "/";
            // Install mocks before the first request on a fresh page.
            if (plan) manualPlan = { ...plan, route };
            else await collector.open(route);
          } else if (plan?.mocks.length && ["waitForKey", "waitForMock", "waitForMockPending", "waitForLocator", "explore"].includes(plan.steps[0]!.type)) {
            // A data-only Studio plan with no route must re-fetch the current
            // page. Action-first manual plans may depend on an open dialog.
            manualPlan = { ...plan, route: collector.activePage.url() };
          }
        }
        const additionalEvidence: Array<{ taskId: string; keyPath: string; evidenceId: string }> = [];
        const evidence = manualPlan
          ? await collector.executePlan(manualPlan, "manual", async finishBy => {
            additionalEvidence.push(...await this.manualBatch(sessionId, keyPath, generation, collector, undefined, finishBy));
          })
          : await collector.listenAndCapture(keyPath, 5_000);
        if (generation !== this.manualGeneration) throw new Error("手动采集已切换到其他任务");
        const evidenceId = store.addEvidence(task.id, evidence);
        additionalEvidence.push(...await this.manualBatch(sessionId, keyPath, generation, collector, evidence.mockHits));
        return { taskId: task.id, keyPath, captured: true, evidenceId, evidence, additionalEvidence };
      }, 0));
    } catch (error) {
      const reason = describeFailure(error);
      if (generation === this.manualGeneration) store.markTask(task.id, "needs_manual", reason, ["needs_manual"]);
      if (error instanceof CollectorError && error.details.failedStep) throw error;
      throw new Error(reason);
    } finally {
      if (generation === this.manualGeneration) {
        this.collectors.get(sessionId)?.setMockRules([]);
        this.manualActive = false;
        this.kickDeterministicQueue(sessionId);
      }
    }
  }

  private async manualBatch(sessionId: string, key: string, generation: number, collector: BrowserCollector, mockHits?: MockHit[], finishBy?: number) {
    // The primary evidence is committed. A transient sibling or dialog closing
    // during the optional batch must never demote it to needs_manual again.
    try {
      return await this.captureVisibleBatch(sessionId, key, "manual", () => generation === this.manualGeneration, collector, mockHits, finishBy);
    } catch (error) {
      console.error("[collect-i18n] manual batch failed", describeFailure(error));
      return [];
    }
  }

  private async startManual(sessionId: string, keyPath: string, route?: string, mocks: MockRule[] = []): Promise<Record<string, unknown>> {
    const store = this.store!;
    const task = store.taskByKey(sessionId, keyPath);
    if (!task) throw new Error(`会话中不存在词条：${keyPath}`);
    if (sessionId !== this.options.sessionId) throw new Error("会话不属于当前服务");
    if (task.status === "captured") return { taskId: task.id, keyPath, captured: true, listening: false };
    store.startManual(task.id);
    const generation = ++this.manualGeneration;
    this.manualActive = true;
    try {
      await this.exclusive(async () => {
        if (generation !== this.manualGeneration) return;
        await this.withBrowser(sessionId, async (collector) => {
          collector.setMockRules(mocks);
          if (route || collector.isBlank()) await collector.open(route || preferredAgentRoute(task) || "/");
          else if (mocks.length) await collector.open(collector.activePage.url());
        });
      });
    } catch (error) {
      if (generation === this.manualGeneration) {
        this.collectors.get(sessionId)?.setMockRules([]);
        this.manualActive = false;
        store.markTask(task.id, "needs_manual", describeFailure(error), ["needs_manual"]);
        this.kickDeterministicQueue(sessionId);
      }
      throw error;
    }
    void this.runManualListener(task.id, sessionId, keyPath, generation);
    return {
      taskId: task.id,
      keyPath,
      chinese: task.chinese,
      sourceFile: task.relativeFile,
      routeHints: task.routeHints,
      actionHints: task.actionHints,
      listening: true,
      generation,
      appUrl: this.appUrl,
    };
  }

  private async runManualListener(taskId: string, sessionId: string, keyPath: string, generation: number): Promise<void> {
    const deadline = Date.now() + 30 * 60_000;
    while (!this.stopping && generation === this.manualGeneration && Date.now() < deadline) {
      try {
        const captured = await this.exclusive(() => this.withBrowser(sessionId, async (collector) => {
          if (generation !== this.manualGeneration) return false;
          const target = await collector.waitForKey(keyPath, 750);
          if (generation !== this.manualGeneration) return false;
          const evidence = await collector.capture(target, "manual");
          if (generation !== this.manualGeneration) return false;
          this.store!.addEvidence(taskId, evidence);
          await this.manualBatch(sessionId, keyPath, generation, collector, evidence.mockHits);
          return true;
        }));
        if (captured) {
          if (generation === this.manualGeneration) {
            this.collectors.get(sessionId)?.setMockRules([]);
            this.manualActive = false;
          }
          this.kickDeterministicQueue(sessionId);
          return;
        }
      } catch (error) {
        if (this.stopping || generation !== this.manualGeneration) return;
        if (collectorErrorCode(error) !== "key_not_found") {
          // Navigation can briefly replace the execution context; keep the
          // listener alive, but retain the latest diagnostic for the operator.
          this.store?.markTask(taskId, "needs_manual", describeFailure(error), ["needs_manual"]);
        }
      }
      await new Promise((done) => setTimeout(done, 150));
    }
    if (!this.stopping && generation === this.manualGeneration) {
      this.collectors.get(sessionId)?.setMockRules([]);
      this.manualActive = false;
      this.store?.markTask(taskId, "needs_manual", `人工监听超时：${keyPath}`, ["needs_manual"]);
      this.kickDeterministicQueue(sessionId);
    }
  }

  private async localeRoots(sessionId: string) {
    const store = this.store!;
    const session = store.session(sessionId);
    if (!session) throw new Error(`会话不存在：${sessionId}`);
    const projectRoot = session.project_root as string;
    const files = await discoverLocaleFiles({ projectRoot, roots: this.options.config.locales.roots });
    const targetDirectories = [...new Set(files.filter((file) => file.locale === "en-us").map((file) => file.localeDirectory))];
    if (targetDirectories.length > 1) throw new Error(`检测到多个 en-us 目录，请缩小 locales.roots：${targetDirectories.join("、")}`);
    if (targetDirectories.length === 1) return { projectRoot, englishRoot: targetDirectories[0]! };
    const chineseFile = files.find((file) => file.locale === "zh-cn");
    if (!chineseFile) throw new Error("未找到 zh-cn 语言包目录");
    const englishRoot = chineseFile.namespace === ""
      ? chineseFile.localeDirectory
      : join(dirname(chineseFile.localeDirectory), "en-us");
    return { projectRoot, englishRoot };
  }

  private async exportSession(sessionId: string, destination?: string) {
    if (!destination) return exportSessionFiles(this.store!, sessionId);
    const { projectRoot } = this.options.config;
    // Both files are written together. Check the sibling as well before writing either.
    const output = await resolveStateFile(projectRoot, destination, false);
    await resolveStateFile(projectRoot, htmlPathForWorkbook(output), false);
    return exportSessionFiles(this.store!, sessionId, output);
  }

  private async route(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? "/", this.serviceUrl ?? "http://127.0.0.1");
    if (url.pathname === "/auth" && request.method === "GET") {
      const supplied = url.searchParams.get("capability") ?? undefined;
      if (!safeEqual(supplied, this.capability)) {
        sendJson(response, 401, { ok: false, error: { code: "unauthorized", message: "服务令牌无效" } });
        return;
      }
      response.writeHead(303, {
        location: "/",
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
        "set-cookie": `${this.capabilityCookie}=${encodeURIComponent(this.capability)}; HttpOnly; SameSite=Strict; Path=/`,
      });
      response.end();
      return;
    }
    if (url.pathname.startsWith("/api/") && !requestAuthorized(request, this.capabilityCookie, this.capability, this.serviceUrl ?? url.origin)) {
      sendJson(response, 401, { ok: false, error: { code: "unauthorized", message: "缺少有效的本地服务令牌" } });
      return;
    }
    const store = this.store!;
    if (url.pathname === "/api/health") {
      const data = { sessionId: this.options.sessionId };
      sendJson(response, 200, { ok: true, ...data, data });
      return;
    }
    if (url.pathname === "/api/shutdown" && request.method === "POST") {
      sendJson(response, 202, { ok: true, data: { stopping: true, sessionId: this.options.sessionId } });
      setImmediate(() => {
        void (async () => {
          try { await this.stop(); }
          catch (error) { console.error("[collect-i18n] graceful shutdown failed", error); }
          try { await this.options.onShutdownRequest?.(); }
          catch (error) { console.error("[collect-i18n] shutdown finalizer failed", error); }
        })();
      });
      return;
    }
    if (url.pathname === "/api/status") { sendJson(response, 200, { ok: true, data: store.status(url.searchParams.get("session") ?? this.options.sessionId) }); return; }
    if (url.pathname === "/api/events") {
      try {
        const after = nonNegativeCursor(url.searchParams.get("after"), 0);
        const limit = pageLimit(url.searchParams.get("limit"), 200);
        sendJson(response, 200, { ok: true, data: store.eventPage(url.searchParams.get("session") ?? this.options.sessionId, after, limit) });
      } catch (error) {
        if (!(error instanceof InvalidQueryParameterError)) throw error;
        sendJson(response, 400, { ok: false, error: { code: error.code, message: error.message } });
      }
      return;
    }
    if (url.pathname === "/api/tasks") {
      try {
        const statuses = statusFilter(url.searchParams.get("status"));
        const limit = pageLimit(url.searchParams.get("limit"), 500);
        const afterKey = url.searchParams.get("afterKey") || undefined;
        sendJson(response, 200, { ok: true, data: store.taskPage(url.searchParams.get("session") ?? this.options.sessionId, statuses, afterKey, limit) });
      } catch (error) {
        if (!(error instanceof InvalidQueryParameterError)) throw error;
        sendJson(response, 400, { ok: false, error: { code: error.code, message: error.message } });
      }
      return;
    }
    if (url.pathname === "/api/evidence") { sendJson(response, 200, { ok: true, data: store.listEvidence(url.searchParams.get("session") ?? this.options.sessionId, Number(url.searchParams.get("limit") ?? 500)) }); return; }
    if (url.pathname === "/api/runtime") {
      const sessionId = url.searchParams.get("session") ?? this.options.sessionId;
      const inspection = await this.exclusive(async () => (await this.collector(sessionId)).inspectRuntime(Number(url.searchParams.get("limit") ?? 200)));
      sendJson(response, 200, { ok: true, data: inspection }); return;
    }
    if (url.pathname === "/api/artifact") {
      const evidence = store.evidence(url.searchParams.get("id") ?? "");
      if (!evidence) { sendJson(response, 404, { ok: false, error: { message: "证据不存在" } }); return; }
      const file = resolve(String(evidence.screenshot_path));
      const roots = [join(this.stateRoot, "evidence"), sessionArtifacts(this.stateRoot, String(evidence.session_id)).evidenceDir];
      const root = roots.find(dir => isPathInside(dir, file));
      if (!root || !/\.png$/i.test(file) || !isPathInside(join(await realpath(this.stateRoot), relative(this.stateRoot, root)), await realpath(file))) {
        sendJson(response, 403, { ok: false }); return;
      }
      response.writeHead(200, { "content-type": "image/png", "cache-control": "private, max-age=300" }); response.end(await readFile(file)); return;
    }
    if (url.pathname.startsWith("/api/task/") && request.method === "GET") {
      const task = store.task(decodeURIComponent(url.pathname.slice("/api/task/".length)));
      sendJson(response, task ? 200 : 404, task ? { ok: true, data: task } : { ok: false, error: { code: "not_found", message: "任务不存在" } }); return;
    }
    if (url.pathname === "/api/agent/execute" && request.method === "POST") {
      const body = await bodyJson(request);
      sendJson(response, 200, { ok: true, data: await this.executeAgent(String(body.taskId ?? ""), body.plan) }); return;
    }
    if (url.pathname === "/api/deterministic/resume" && request.method === "POST") {
      // run (nextAction deterministic_continue) leaves the session running and
      // re-kicks the queue so the Skill's "keep polling status" flow observes
      // progress instead of a wedged idle service. Idempotent: the queue guard
      // deduplicates concurrent kicks.
      const sessionId = url.searchParams.get("session") ?? this.options.sessionId;
      this.kickDeterministicQueue(sessionId);
      sendJson(response, 202, { ok: true, data: { triggered: true, sessionId } }); return;
    }
    if (url.pathname === "/api/session/resume" && request.method === "POST") {
      // agent execute / manual open against a live service whose session an
      // older `run` closed: resume it before evidence writes hit the
      // session-running guard.
      const body = await bodyJson(request);
      const sessionId = String(body.sessionId ?? this.options.sessionId);
      this.store!.resumeSession(sessionId);
      this.kickDeterministicQueue(sessionId);
      sendJson(response, 200, { ok: true, data: { resumed: true, sessionId } }); return;
    }
    if (url.pathname === "/api/manual/capture" && request.method === "POST") {
      const body = await bodyJson(request);
      const data = await this.captureManual(String(body.sessionId ?? this.options.sessionId), String(body.keyPath ?? ""), body.plan);
      sendJson(response, 200, { ok: true, data }); return;
    }
    if (url.pathname === "/api/manual/open" && request.method === "POST") {
      const body = await bodyJson(request);
      sendJson(response, 200, { ok: true, data: await this.startManual(String(body.sessionId ?? this.options.sessionId), String(body.keyPath ?? ""), typeof body.route === "string" ? body.route : undefined, Array.isArray(body.mocks) ? body.mocks as MockRule[] : []) }); return;
    }
    if (url.pathname === "/api/export" && request.method === "POST") {
      const body = await bodyJson(request);
      const sessionId = String(body.sessionId ?? this.options.sessionId);
      const output = body.output === undefined ? undefined : String(body.output);
      sendJson(response, 200, { ok: true, data: await this.exportSession(sessionId, output) }); return;
    }
    if (url.pathname === "/api/export-file" && request.method === "GET") {
      const sessionId = url.searchParams.get("session") ?? this.options.sessionId;
      const format = url.searchParams.get("format") ?? "xlsx";
      if (!/^[A-Za-z0-9_-]+$/.test(sessionId) || (format !== "xlsx" && format !== "html")) {
        sendJson(response, 400, { ok: false, error: { code: "invalid_query_parameter", message: "请指定有效的会话 ID 和下载格式（xlsx 或 html）" } });
        return;
      }
      // Reuse the same export while concurrent requests for both formats are pending.
      let pending = this.downloads.get(sessionId);
      if (!pending) {
        pending = this.exportSession(sessionId)
          .finally(() => this.downloads.delete(sessionId));
        this.downloads.set(sessionId, pending);
      }
      const files = await pending;
      const html = format === "html";
      response.writeHead(200, {
        "content-type": html ? "text/html; charset=utf-8" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "content-disposition": `attachment; filename="collect-i18n-${sessionId}.${format}"`,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        // Only downloaded files may run the offline viewer, never the authenticated Studio origin.
        ...(html && { "content-security-policy": "sandbox; default-src 'none'; frame-ancestors 'none'; base-uri 'none'" }),
      });
      // Stream the requested file without buffering a second copy.
      const stream = createReadStream(html ? files.htmlPath : files.outputPath);
      stream.on("error", (error) => {
        if (!response.headersSent) {
          response.writeHead(500, { "content-type": "application/json; charset=utf-8" });
          response.end(JSON.stringify({ ok: false, error: { code: "export_stream_failed", message: error.message } }));
        } else {
          response.destroy(error);
        }
      });
      stream.pipe(response);
      return;
    }
    if (url.pathname === "/api/import" && request.method === "POST") {
      const body = await bodyJson(request);
      const sessionId = String(body.sessionId ?? this.options.sessionId);
      const roots = await this.localeRoots(sessionId);
      const catalog = store.localeCatalog(sessionId, roots.englishRoot);
      const workbookPath = await resolveStateFile(roots.projectRoot, String(body.file ?? ""), true);
      const result = await importTranslationWorkbook({ workbookPath, catalog, englishRoot: roots.englishRoot, apply: body.apply === true, backup: true });
      sendJson(response, 200, { ok: true, data: result }); return;
    }
    if (url.pathname === "/api/import-upload" && request.method === "POST") {
      const sessionId = url.searchParams.get("session") ?? this.options.sessionId;
      const roots = await this.localeRoots(sessionId);
      const uploadDirectory = join(roots.projectRoot, ".collect-i18n", "imports");
      await mkdir(uploadDirectory, { recursive: true });
      // Random suffix: two uploads in the same millisecond (or a replayed
      // request) must not silently overwrite each other's workbook.
      const file = join(uploadDirectory, `${Date.now()}-${randomUUID().slice(0, 8)}-translation-return.xlsx`);
      await writeFile(file, await bodyBuffer(request));
      const catalog = store.localeCatalog(sessionId, roots.englishRoot);
      const result = await importTranslationWorkbook({ workbookPath: file, catalog, englishRoot: roots.englishRoot, apply: url.searchParams.get("apply") === "true", backup: true });
      sendJson(response, 200, { ok: true, data: result }); return;
    }
    if (url.pathname.startsWith("/api/")) { sendJson(response, 404, { ok: false, error: { code: "not_found", message: "接口不存在" } }); return; }
    if (
      !requestAuthorized(request, this.capabilityCookie, this.capability, this.serviceUrl ?? url.origin) &&
      (url.pathname === "/" || !/\.[^/]+$/.test(url.pathname))
    ) {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      response.end(guidancePage());
      return;
    }
    await this.serveStudio(url.pathname, response);
  }

  private async serveStudio(pathname: string, response: ServerResponse): Promise<void> {
    const root = this.options.studioDirectory ? resolve(this.options.studioDirectory) : undefined;
    if (!root) {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(fallbackStudio(this.options.sessionId));
      return;
    }
    const relativePath = pathname === "/" ? "index.html" : normalize(pathname).replace(/^([/\\])+/, "");
    const candidate = resolve(root, relativePath);
    if (!isPathInside(root, candidate)) { sendJson(response, 403, { ok: false }); return; }
    let file = candidate;
    try { if (!(await stat(file)).isFile()) file = join(root, "index.html"); } catch { file = join(root, "index.html"); }
    response.writeHead(200, {
      "content-type": contentType(file),
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
    });
    response.end(await readFile(file));
  }
}
