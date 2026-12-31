#!/usr/bin/env node
import { existsSync } from "node:fs";
import { access, mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Command } from "commander";
import { analyzeProject, discoverScenarioSources } from "@collect-i18n/analyzer";
import { commandFailure, commandSuccess, type LocaleSettings, type ProjectConfig } from "@collect-i18n/core";
import { runImport, summarizeImport } from "./imports.js";
import { archivePlan, artifactSummary, exportSessionFiles, importReports, refreshArtifacts, verifyArtifacts } from "./artifacts.js";
import { legacyStateRoot, resolveStateRoot, sessionArtifacts } from "./state-root.js";
import { browserLaunchOptions, parseTriggerPlan, playwrightModule } from "@collect-i18n/runner";
import { configPath, createDefaultConfig, doctorProject, loadConfig, localePreflight, readLocaleSettings, saveConfig } from "./config.js";
import { callService, readServiceDescriptor, serviceDescriptorPath, ServicePlanError, type ServiceDescriptor } from "./service-client.js";
import { LocalService } from "./service.js";
import { hasLiveServiceLock } from "./service-lock.js";
import { BackgroundStartError, launchBackground, removeDescriptorIfMatches } from "./background-service.js";
import { buildServeCommand } from "./service-command.js";
import { preferredAgentRoute, StateStore } from "./store.js";
import { executeRunPlans, interactionPlans, prepareRunPlans, previewRunPlans, withInteractions, withTaskRoute, type InteractionOptions } from "./interactions.js";

// The standalone Skill and DSH engine carry the built Studio beside bin.js.
// Only a workspace CLI should look up the workspace's apps directory.
const studioDirectory = fileURLToPath(new URL(
  existsSync(new URL("./bootstrap.mjs", import.meta.url)) ? "./studio/" : "../../../apps/studio/dist/",
  import.meta.url,
));

interface GlobalOptions { json?: boolean; project?: string }

function output(command: Command, name: string, data: unknown, warnings: string[] = []): void {
  const options = command.optsWithGlobals<GlobalOptions>();
  if (options.json) process.stdout.write(`${JSON.stringify(commandSuccess(name, data, warnings))}\n`);
  else process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
}

function projectOf(command: Command): string {
  return resolve(command.optsWithGlobals<GlobalOptions>().project ?? process.cwd());
}

async function analyze(config: ProjectConfig) {
  return analyzeProject({
    projectRoot: config.projectRoot,
    roots: config.locales.roots,
    sourceOnly: true,
  });
}

async function descriptorAlive(projectRoot: string): Promise<ServiceDescriptor | undefined> {
  try {
    const descriptor = await readServiceDescriptor(projectRoot);
    await callService(projectRoot, "/api/health", { signal: AbortSignal.timeout(1_500) });
    return descriptor;
  } catch { return undefined; }
}

async function closeDescriptorSession(projectRoot: string, descriptor: ServiceDescriptor, status: "interrupted" | "failed" = "interrupted"): Promise<void> {
  const store = await StateStore.open(projectRoot);
  try {
    const session = store.session(descriptor.sessionId);
    if (session && resolve(String(session.project_root)).toLowerCase() === resolve(projectRoot).toLowerCase()) {
      store.closeSession(descriptor.sessionId, status);
    }
  } finally { store.close(); }
}

async function retireStaleDescriptor(projectRoot: string): Promise<ServiceDescriptor | undefined> {
  // A live startup lock means a service is booting or running even though the
  // descriptor has not landed yet (Vite still compiling). Interrupting its
  // sessions here used to kill a concurrent boot mid-capture; fail fast with
  // the actionable message instead of guessing "dead".
  if (hasLiveServiceLock(projectRoot)) {
    throw new Error("检测到另一个采集服务正在运行或启动中，已保留其会话不被打断；请先运行 collect-i18n stop 或稍后重试");
  }
  try {
    const descriptor = await readServiceDescriptor(projectRoot);
    const store = await StateStore.open(projectRoot);
    try { store.interruptProjectSessions(projectRoot); } finally { store.close(); }
    await removeDescriptorIfMatches(projectRoot, descriptor);
    return descriptor;
  } catch {
    await rm(serviceDescriptorPath(projectRoot), { force: true });
    const store = await StateStore.open(projectRoot);
    try { store.interruptProjectSessions(projectRoot); } finally { store.close(); }
    return undefined;
  }
}

async function writeDescriptor(projectRoot: string, descriptor: ServiceDescriptor): Promise<void> {
  await mkdir(dirname(serviceDescriptorPath(projectRoot)), { recursive: true });
  await writeFile(serviceDescriptorPath(projectRoot), `${JSON.stringify(descriptor, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
}

async function startBackground(projectRoot: string, sessionId: string): Promise<ServiceDescriptor> {
  const executable = fileURLToPath(import.meta.url);
  // Keep the service in the spawned process. The tsx CLI would fork a second
  // process, making child.pid different from the owner of the service lock.
  const loader = executable.endsWith(".ts") ? import.meta.resolve("tsx") : undefined;
  return launchBackground(projectRoot, sessionId, buildServeCommand(executable, projectRoot, sessionId, loader));
}

async function resumeStoredSession(projectRoot: string, sessionId: string): Promise<void> {
  const store = await StateStore.open(projectRoot);
  try {
    const session = store.session(sessionId);
    if (!session) throw new Error(`会话不存在：${sessionId}`);
    if (resolve(String(session.project_root)).toLowerCase() !== resolve(projectRoot).toLowerCase()) {
      throw new Error(`会话不属于当前项目：${sessionId}`);
    }
    store.resumeSession(sessionId);
  } finally {
    store.close();
  }
}

async function ensureSessionService(projectRoot: string, sessionId: string): Promise<ServiceDescriptor> {
  const existing = await descriptorAlive(projectRoot);
  if (existing) {
    if (existing.sessionId !== sessionId) {
      throw new Error(`当前服务正在管理另一采集会话：${existing.sessionId}`);
    }
    // A live service can still own a stopped session (e.g. closed by an older
    // `run` before the Skill continued). agent/manual evidence writes require
    // a running session, so resume it through the service before proceeding —
    // the same restoration `start --session` performs when no service is alive.
    const store = await StateStore.open(projectRoot);
    let sessionStatus: string | undefined;
    try {
      const session = store.session(sessionId);
      sessionStatus = session ? String(session.status) : undefined;
    } finally { store.close(); }
    if (sessionStatus !== undefined && sessionStatus !== "running") {
      await callService(projectRoot, "/api/session/resume", {
        method: "POST",
        body: JSON.stringify({ sessionId }),
        signal: AbortSignal.timeout(10_000),
      });
    }
    return existing;
  }

  await retireStaleDescriptor(projectRoot);
  await resumeStoredSession(projectRoot, sessionId);
  try {
    return await startBackground(projectRoot, sessionId);
  } catch (error) {
    const store = await StateStore.open(projectRoot);
    try { store.closeSession(sessionId, "interrupted"); } finally { store.close(); }
    throw error;
  }
}

/** A one-command service, shared by foreground run and batch recovery. */
async function temporaryService(projectRoot: string, config: ProjectConfig, sessionId: string) {
  let descriptor: ServiceDescriptor | undefined;
  const service = new LocalService({
    config, sessionId, studioDirectory,
    onShutdownRequest: async () => { await removeDescriptorIfMatches(projectRoot, descriptor); },
  });
  try {
    const started = await service.start();
    descriptor = { pid: process.pid, projectRoot, sessionId, ...started, startedAt: new Date().toISOString() };
    await writeDescriptor(projectRoot, descriptor);
  } catch (error) {
    await service.stop().catch(() => undefined);
    const failedStore = await StateStore.open(projectRoot);
    try { failedStore.closeSession(sessionId, "failed"); } finally { failedStore.close(); }
    throw error;
  }
  let closed = false;
  return { descriptor, async close() {
    if (closed) return;
    closed = true;
    try { await service.stop(); }
    finally { await removeDescriptorIfMatches(projectRoot, descriptor); }
  } };
}

async function ensureBatchService(projectRoot: string, sessionId: string, foreground?: boolean) {
  if (!foreground || await descriptorAlive(projectRoot)) {
    try {
      await ensureSessionService(projectRoot, sessionId);
      return;
    } catch (error) {
      if (!(error instanceof BackgroundStartError && error.canRetryForeground)) throw error;
    }
  }
  const config = await loadConfig(projectRoot);
  await retireStaleDescriptor(projectRoot);
  await resumeStoredSession(projectRoot, sessionId);
  return temporaryService(projectRoot, config, sessionId);
}

async function pathExists(path: string): Promise<boolean> {
  try { await access(path); return true; }
  catch { return false; }
}

async function checkScope(projectRoot: string, sessionId: string, keys?: string[]): Promise<void> {
  const store = await StateStore.open(projectRoot);
  try { store.assertSessionScope(sessionId, keys); } finally { store.close(); }
}

async function prepareWorkflow(
  projectRoot: string,
  opts: { foreground?: boolean; session?: string; key?: string[]; planKeys: string[]; localeSettings?: LocaleSettings },
): Promise<{ descriptor: ServiceDescriptor; config: ProjectConfig; reused: boolean; foreground: boolean; sessionId: string }> {
  const existing = await descriptorAlive(projectRoot);
  if (existing) {
    if (opts.session && opts.session !== existing.sessionId) throw new Error(`当前服务正在管理另一采集会话：${existing.sessionId}`);
    if (opts.localeSettings) throw new Error("采集服务运行中，不能替换会话语言设置");
    if (!opts.session || opts.key) await checkScope(projectRoot, existing.sessionId, opts.key);
    if (opts.planKeys.length) {
      const store = await StateStore.open(projectRoot);
      try {
        for (const key of opts.planKeys) {
          if (!store.taskByKey(existing.sessionId, key)) throw new Error(`交互计划的词条不在会话范围内：${key}`);
        }
      } finally { store.close(); }
    }
    await ensureSessionService(projectRoot, existing.sessionId);
    return { descriptor: existing, config: await loadConfig(projectRoot), reused: true, foreground: false, sessionId: existing.sessionId };
  }

  await retireStaleDescriptor(projectRoot);
  const doctor = await doctorProject(projectRoot);
  if (!doctor.ready) {
    throw new Error(`项目环境检查未通过：${doctor.checks.filter((check) => check.required && !check.ok).map((check) => check.label).join("、")}`);
  }
  const configured = await pathExists(configPath(projectRoot));
  const config = configured || opts.session
    ? await loadConfig(projectRoot)
    : await createDefaultConfig(projectRoot);
  if (!configured) await saveConfig(config);
  if (!config.instrumentation.enabled) throw new Error("运行时采集要求 instrumentation.enabled=true，请修改 .collect-i18n/config.json");

  const store = await StateStore.open(projectRoot);
  let sessionId: string;
  try {
    if (opts.session) {
      sessionId = opts.session;
      const session = store.session(sessionId);
      if (!session || resolve(String(session.project_root)) !== resolve(projectRoot)) throw new Error(`当前项目没有会话：${sessionId}`);
      if (opts.key) store.assertSessionScope(sessionId, opts.key);
      for (const key of opts.planKeys) {
        if (!store.taskByKey(sessionId, key)) throw new Error(`交互计划的词条不在会话范围内：${key}`);
      }
      store.resumeSession(sessionId, opts.localeSettings);
    } else {
      const analysis = await analyze(config);
      const catalog = new Set(analysis.catalog.keys.map(key => key.keyPath));
      for (const key of opts.planKeys) {
        if (!catalog.has(key)) throw new Error(`交互计划包含未知词条：${key}`);
      }
      const projectId = store.syncProject(projectRoot, config, analysis);
      sessionId = store.createSession(projectId, config.app.baseUrl, undefined, opts.key, opts.localeSettings);
      store.inheritPlans(sessionId, projectId);
    }
  } finally { store.close(); }
  if (!opts.foreground) {
    try {
      return { descriptor: await startBackground(projectRoot, sessionId), config, reused: Boolean(opts.session), foreground: false, sessionId };
    } catch (error) {
      if (!(error instanceof BackgroundStartError && error.canRetryForeground)) {
        const failedStore = await StateStore.open(projectRoot);
        try { failedStore.closeSession(sessionId, "failed"); } finally { failedStore.close(); }
        throw error;
      }
      process.stderr.write(`[collect-i18n] ${error.message} 已切换到前台运行。\n`);
      await resumeStoredSession(projectRoot, sessionId);
    }
  }
  // The in-process service fills in its descriptor immediately after startup.
  return { descriptor: { pid: process.pid, projectRoot, sessionId, startedAt: new Date().toISOString() } as ServiceDescriptor,
    config, reused: Boolean(opts.session), foreground: true, sessionId };
}

interface AutomaticProgress {
  processed: number;
  total: number;
  percent: number;
  captured: number;
  deferred: number;
  failed: number;
  currentKey?: string;
}

function automaticProgress(status: Record<string, unknown>): AutomaticProgress {
  const counts = status.counts as Record<string, number>;
  const automatic = status.automatic as Partial<AutomaticProgress> | undefined;
  const total = Number(automatic?.total ?? counts.total ?? 0);
  const processed = Number(
    automatic?.processed ?? Math.max(0, total - Number(counts.pending ?? 0) - Number(counts.running ?? 0)),
  );
  return {
    processed,
    total,
    percent: Number(automatic?.percent ?? (total === 0 ? 100 : (processed / total) * 100)),
    captured: Number(automatic?.captured ?? counts.captured ?? 0),
    deferred: Number(
      automatic?.deferred ?? Number(counts.needs_agent ?? 0) + Number(counts.needs_manual ?? 0),
    ),
    failed: Number(automatic?.failed ?? counts.failed ?? 0),
    currentKey:
      typeof automatic?.currentKey === "string"
        ? automatic.currentKey
        : typeof (status.current as { key_path?: unknown } | undefined)?.key_path === "string"
          ? String((status.current as { key_path: string }).key_path)
          : undefined,
  };
}

async function waitForDeterministicQueue(
  projectRoot: string,
  sessionId: string,
  timeoutMs: number,
  onProgress?: (progress: AutomaticProgress) => void,
): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;
  let previous = "";
  // One long-lived store instead of open/migrate/close every 500ms: the full
  // migration pass runs on every open, so re-opening per poll made the wait
  // loop burn SQLite cycles without contributing anything.
  const store = await StateStore.open(projectRoot);
  try {
    for (;;) {
      const status = store.status(sessionId);
      const progress = automaticProgress(status);
      const signature = JSON.stringify(progress);
      if (signature !== previous) {
        previous = signature;
        onProgress?.(progress);
      }
      const counts = status.counts as Record<string, number>;
      if (String(status.status) !== "running") return { ...status, serviceInterrupted: true };
      if (counts.pending === 0 && counts.running === 0) return status;
      if (Date.now() >= deadline) return { ...status, deterministicWaitTimedOut: true };
      await new Promise((done) => setTimeout(done, 500));
    }
  } finally {
    store.close();
  }
}

const program = new Command();
program
  .name("collect-i18n")
  .description("Vue 国际化词条运行时证据采集、截图与英文回稿工具")
  .version("0.22.0")
  .option("--project <path>", "Vue 项目根目录", process.cwd())
  .option("--json", "输出稳定的 JSON 协议")
  .option("--non-interactive", "禁用交互提示");

program.command("doctor")
  .description("检查项目与运行环境，不写入文件")
  .option("--locale-file <file>", "校验当前项目的语言设置 JSON，不启动浏览器")
  .action(async (options: { localeFile?: string }, command) => {
    const root = projectOf(command);
    const report = await doctorProject(root);
    const channel = existsSync(configPath(root)) ? (await loadConfig(root)).browser.channel : undefined;
    const driver = playwrightModule();
    const browserRuntime = {
      driver: driver === new URL("./driver/index.mjs", import.meta.url).href ? "bundled" : driver === "playwright-core" ? "workspace" : "explicit",
      ...browserLaunchOptions(channel),
    };
    output(command, "doctor", { ...report, browserRuntime, localePreflight: await localePreflight(root, await readLocaleSettings(options.localeFile)) });
  });

program.command("init")
  .description("初始化配置、扫描语言包和源码")
  .action(async (_options, command) => {
    const projectRoot = projectOf(command);
    const doctor = await doctorProject(projectRoot);
    if (!doctor.ready) throw new Error(`项目环境检查未通过：${doctor.checks.filter((check) => check.required && !check.ok).map((check) => check.label).join("、")}`);
    const config = await createDefaultConfig(projectRoot);
    const configFile = await saveConfig(config);
    const analysis = await analyze(config);
    const store = await StateStore.open(projectRoot);
    const projectId = store.syncProject(projectRoot, config, analysis);
    store.close();
    output(command, "init", {
      projectId,
      projectRoot,
      configFile,
      localeKeys: analysis.catalog.keys.length,
      routeHints: analysis.source.routeHints.length,
      routerMode: analysis.routerMode,
      discoveredRoutes: analysis.discoveredRoutes,
      actionHints: analysis.source.actionHints.length,
      unusedKeys: analysis.unusedKeys.length,
      unknownKeys: analysis.unknownKeys,
      diagnostics: analysis.catalog.diagnostics.concat(analysis.source.diagnostics),
    });
  });

program.command("scan")
  .description("重新扫描并刷新本地项目索引")
  .action(async (_options, command) => {
    const projectRoot = projectOf(command);
    const config = await loadConfig(projectRoot);
    const analysis = await analyze(config);
    const store = await StateStore.open(projectRoot);
    const projectId = store.syncProject(projectRoot, config, analysis);
    store.close();
    output(command, "scan", {
      projectId, keys: analysis.catalog.keys.length,
      routes: analysis.source.routeHints.length, routeHints: analysis.source.routeHints.length,
      routerMode: analysis.routerMode, discoveredRoutes: analysis.discoveredRoutes,
      actions: analysis.source.actionHints.length, diagnostics: [...analysis.catalog.diagnostics, ...analysis.source.diagnostics],
    });
  });

program.command("start")
  .description("启动后台采集服务、项目 Vite 服务和本地工作台")
  .option("--background", "后台运行", true)
  .option("--foreground", "前台运行")
  .option("--session <id>", "恢复指定的已停止或中断会话")
  .option("--locale-file <file>", "使用按目标项目构造的语言设置 JSON，仅作用于本会话")
  .option("--key <keyPath...>", "只采集指定的完整 Key Path，可重复")
  .action(async (options: { foreground?: boolean; session?: string; key?: string[]; localeFile?: string }, command) => {
    const localeSettings = await readLocaleSettings(options.localeFile);
    if (options.session && options.key) throw new Error("恢复会话时不能通过 --key 更改词条范围");
    const projectRoot = projectOf(command);
    const existing = await descriptorAlive(projectRoot);
    if (existing) {
      if (localeSettings) throw new Error("采集服务运行中，不能替换会话语言设置");
      if (options.session && existing.sessionId !== options.session) {
        throw new Error(`当前服务正在管理另一采集会话：${existing.sessionId}`);
      }
      if (!options.session) await checkScope(projectRoot, existing.sessionId, options.key);
      output(command, "start", { ...existing, reused: true, artifacts: sessionArtifacts(resolveStateRoot(projectRoot), existing.sessionId) });
      return;
    }
    await new Promise((done) => setTimeout(done, 250));
    const recovered = await descriptorAlive(projectRoot);
    if (recovered) {
      if (localeSettings) throw new Error("采集服务运行中，不能替换会话语言设置");
      if (options.session && recovered.sessionId !== options.session) {
        throw new Error(`当前服务正在管理另一采集会话：${recovered.sessionId}`);
      }
      if (!options.session) await checkScope(projectRoot, recovered.sessionId, options.key);
      output(command, "start", { ...recovered, reused: true, artifacts: sessionArtifacts(resolveStateRoot(projectRoot), recovered.sessionId) });
      return;
    }
    await retireStaleDescriptor(projectRoot);
    const config = await loadConfig(projectRoot);
    if (!config.instrumentation.enabled) throw new Error("运行时采集要求 instrumentation.enabled=true，请修改 .collect-i18n/config.json");
    const store = await StateStore.open(projectRoot);
    let sessionId: string;
    try {
      if (options.session) {
        const session = store.session(options.session);
        if (!session) throw new Error(`会话不存在：${options.session}`);
        if (resolve(String(session.project_root)).toLowerCase() !== resolve(projectRoot).toLowerCase()) {
          throw new Error(`会话不属于当前项目：${options.session}`);
        }
        store.resumeSession(options.session, localeSettings);
        sessionId = options.session;
      } else {
        const analysis = await analyze(config);
        const projectId = store.syncProject(projectRoot, config, analysis);
        sessionId = store.createSession(projectId, config.app.baseUrl, undefined, options.key, localeSettings);
      }
    } finally { store.close(); }
    if (options.foreground) {
      let descriptor: ServiceDescriptor | undefined;
      let finish!: () => void;
      const completion = new Promise<void>((done) => { finish = done; });
      const finalize = async () => {
        await removeDescriptorIfMatches(projectRoot, descriptor);
        finish();
      };
      const service = new LocalService({
        config,
        sessionId,
        studioDirectory,
        onShutdownRequest: finalize,
      });
      try {
        const started = await service.start();
        descriptor = { pid: process.pid, projectRoot, sessionId, ...started, startedAt: new Date().toISOString() };
        await writeDescriptor(projectRoot, descriptor);
        output(command, "start", { ...descriptor, artifacts: sessionArtifacts(resolveStateRoot(projectRoot), sessionId) });
      } catch (error) {
        await service.stop().catch(() => undefined);
        const failedStore = await StateStore.open(projectRoot);
        try { failedStore.closeSession(sessionId, options.session ? "interrupted" : "failed"); } finally { failedStore.close(); }
        await removeDescriptorIfMatches(projectRoot, descriptor);
        throw error;
      }
      const stop = () => {
        void service.stop()
          .catch((error) => process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`))
          .finally(() => finalize());
      };
      process.once("SIGINT", stop); process.once("SIGTERM", stop);
      await completion;
      return;
    }
    try {
      output(command, "start", { ...await startBackground(projectRoot, sessionId), artifacts: sessionArtifacts(resolveStateRoot(projectRoot), sessionId) });
    } catch (error) {
      const failedStore = await StateStore.open(projectRoot);
      try { failedStore.closeSession(sessionId, options.session ? "interrupted" : "failed"); } finally { failedStore.close(); }
      throw error;
    }
  });

withInteractions(program.command("run"))
  .description("采集词条并生成 Excel 和离线 HTML")
  .option("--session <id>", "恢复指定会话，保留已采集证据和原词条范围")
  .option("--output <file>", "Excel 输出路径，同目录同时生成同名 HTML")
  .option("--locale-file <file>", "使用按目标项目构造的语言设置 JSON，仅作用于本会话")
  .option("--key <keyPath...>", "只采集指定的完整 Key Path，可重复")
  .option("--deadline-minutes <minutes>", "完整工作流截止时间", "120")
  .option("--deterministic-timeout-minutes <minutes>", "等待静态队列的最长时间(默认 max(15, ceil(词条数/60)) 自适应)")
  .option("--foreground", "在当前进程中运行采集服务(调试/受限环境用，替代后台守护进程)")
  .action(async (options: InteractionOptions & { session?: string; localeFile?: string; output?: string; key?: string[]; deadlineMinutes: string; deterministicTimeoutMinutes?: string; foreground?: boolean }, command) => {
    const workflowStartedAt = Date.now();
    if (options.localeFile === "-" && options.planFile === "-") throw new Error("语言设置与计划不能同时使用标准输入");
    const localeSettings = await readLocaleSettings(options.localeFile);
    const plans = await interactionPlans(options, options.planFile ? undefined : options.key?.[0], true);
    const planKeys = plans.map(plan => plan.targetKey);
    for (const key of planKeys) {
      if (options.key && !options.key.includes(key)) throw new Error(`交互计划的词条不在 --key 范围内：${key}`);
    }
    const outputPath = options.output ? resolve(options.output) : undefined;
    const projectRoot = projectOf(command);
    // Mirror startBackground's cwd so a foreground service resolves the
    // project's vite config (index.html, plugins) from the right directory.
    process.chdir(projectRoot);
    const deadlineMinutes = Math.max(1, Number(options.deadlineMinutes) || 120);
    const deadlineAt = new Date(workflowStartedAt + deadlineMinutes * 60_000).toISOString();
    const jsonMode = Boolean((command.optsWithGlobals() as GlobalOptions).json);
    if (!jsonMode) process.stderr.write("[collect-i18n] 正在检查项目并启动采集服务…\n");
    const workflow = await prepareWorkflow(projectRoot, { session: options.session, foreground: options.foreground, key: options.key, planKeys, localeSettings });
    const foreground = workflow.foreground
      ? await temporaryService(projectRoot, workflow.config, workflow.sessionId) : undefined;
    if (foreground) workflow.descriptor = foreground.descriptor;
    try {
      const deadlineStore = await StateStore.open(projectRoot);
      let sessionStatus;
      try {
        deadlineStore.setDeadline(workflow.sessionId, deadlineAt);
        sessionStatus = deadlineStore.status(workflow.sessionId);
      } finally { deadlineStore.close(); }
      // R6: adaptive deterministic window. At the measured 34-87 keys/min a
      // fixed 15min default under-budgets 2000+ key projects (research t1),
      // leaving hundreds of pending tasks every run.
      const totalKeys = Number(((sessionStatus.counts as Record<string, number> | undefined)?.total) ?? 0);
      const adaptiveTimeout = Math.max(15, Math.ceil(totalKeys / 60));
      const deterministicTimeoutMinutes = Math.max(1, Number(options.deterministicTimeoutMinutes) || adaptiveTimeout);
      if (!jsonMode) process.stderr.write("[collect-i18n] 自动处理已开始。\n");
      const initial = await waitForDeterministicQueue(
        projectRoot,
        workflow.descriptor.sessionId,
        Math.min(deterministicTimeoutMinutes * 60_000, Math.max(0, Date.parse(deadlineAt) - Date.now())),
        jsonMode
          ? undefined
          : (progress) => {
              const current = progress.currentKey ? ` · 当前 ${progress.currentKey}` : "";
              process.stderr.write(
                `[collect-i18n] 自动处理 ${progress.processed}/${progress.total} (${progress.percent.toFixed(1)}%)` +
                ` · 已截图 ${progress.captured} · 待 Agent/人工 ${progress.deferred}` +
                `${progress.failed ? ` · 失败 ${progress.failed}` : ""}${current}\n`,
              );
            },
      );
      // Deterministic collection has already visited these routes. Blindly
      // reloading them would exhaust the Agent budget for dialogs and menus.
      const store = await StateStore.open(projectRoot);
      let exported, execution, status;
      try {
        const batch = prepareRunPlans(store, workflow.sessionId, plans);
        execution = await executeRunPlans(store, projectRoot, workflow.sessionId, batch, {
          deadlineAt, deferred: Boolean(initial.deterministicWaitTimedOut || initial.serviceInterrupted),
        });
        status = { ...initial, ...store.status(workflow.sessionId) };
        if (!jsonMode) process.stderr.write("[collect-i18n] 自动处理已结束，正在生成 Excel 和离线 HTML…\n");
        exported = await exportSessionFiles(store, workflow.sessionId, outputPath);
      } finally { store.close(); }
      const counts = status.counts as Record<string, number>;
      const unresolved = counts.pending + counts.running + counts.needs_agent + counts.needs_manual + counts.failed;
      const nextAction = counts.failed > 0 || String(status.status) === "failed"
        ? "failed"
        : String(status.status) !== "running" && unresolved > 0
          ? "restart"
          // R6: deterministic work still pending inside a live session means the
          // window ended early; the Skill continues polling the same session
          // instead of mistaking it for Agent/manual work.
          : counts.pending > 0 || counts.running > 0
            ? "deterministic_continue"
            : counts.needs_agent > 0
              ? "agent"
              : counts.needs_manual > 0
                ? "manual"
                : "complete";
      if (workflow.foreground) {
        await foreground?.close();
        const finalStore = await StateStore.open(projectRoot);
        try { status = { ...status, ...finalStore.status(workflow.sessionId) }; }
        finally { finalStore.close(); }
      } else if (nextAction === "deterministic_continue") {
        try {
          await callService(projectRoot, `/api/deterministic/resume?session=${encodeURIComponent(workflow.sessionId)}`, {
            method: "POST", body: "{}", signal: AbortSignal.timeout(5_000),
          });
        } catch (error) {
          if (!jsonMode) process.stderr.write(`[collect-i18n] 确定性队列续跑触发失败：${error instanceof Error ? error.message : String(error)}\n`);
        }
      } else if (nextAction === "complete" || nextAction === "failed") {
        const finalStore = await StateStore.open(projectRoot);
        try {
          finalStore.closeSession(workflow.sessionId, "stopped");
          refreshArtifacts(finalStore, workflow.sessionId);
          status = { ...status, ...finalStore.status(workflow.sessionId) };
        }
        finally { finalStore.close(); }
      }
      output(command, "run", {
        sessionId: workflow.descriptor.sessionId,
        artifacts: sessionArtifacts(resolveStateRoot(projectRoot), workflow.sessionId),
        studioUrl: workflow.foreground ? undefined : workflow.descriptor.studioUrl,
        foreground: workflow.foreground,
        ...execution,
        appUrl: workflow.descriptor.appUrl,
        reused: workflow.reused,
        deadlineAt,
        nextAction,
        status,
        workbook: exported,
      });
    } finally {
      await foreground?.close();
    }
  });

program.command("serve", { hidden: true })
  .requiredOption("--session <id>")
  .action(async (options: { session: string }, command) => {
    const projectRoot = projectOf(command);
    const config = await loadConfig(projectRoot);
    let descriptor: ServiceDescriptor | undefined;
    const finalize = async () => {
      await removeDescriptorIfMatches(projectRoot, descriptor);
      process.exit(0);
    };
    const service = new LocalService({
      config,
      sessionId: options.session,
      studioDirectory,
      onShutdownRequest: finalize,
    });
    try {
      const started = await service.start();
      descriptor = { pid: process.pid, projectRoot, sessionId: options.session, ...started, startedAt: new Date().toISOString() };
      await writeDescriptor(projectRoot, descriptor);
    } catch (error) {
      await service.stop().catch(() => undefined);
      // A different process may have won the startup lock for a resumed session.
      if (!hasLiveServiceLock(projectRoot)) {
        const failedStore = await StateStore.open(projectRoot);
        try { failedStore.closeSession(options.session, "interrupted"); } finally { failedStore.close(); }
      }
      await removeDescriptorIfMatches(projectRoot, descriptor);
      throw error;
    }
    const shutdown = async () => { try { await service.stop(); } finally { await finalize(); } };
    process.once("SIGINT", () => { void shutdown(); }); process.once("SIGTERM", () => { void shutdown(); });
  });

program.command("status")
  .description("查询当前采集进度")
  .option("--session <id>")
  .action(async (options: { session?: string }, command) => {
    const store = await StateStore.open(projectOf(command));
    const sessionId = options.session ?? String(store.latestSession()?.id ?? "");
    if (!sessionId) throw new Error("项目还没有采集会话，请先运行 start");
    const status = store.status(sessionId); store.close(); output(command, "status", status);
  });

program.command("capture")
  .description("在已有会话中依次补采指定计划，自动跳过已采集词条，不重复导出")
  .requiredOption("--session <id>", "需要补采的会话")
  .requiredOption("--plan-file <file>", "单个 TriggerPlan 或有序数组，- 表示标准输入")
  .option("--dry-run", "只校验计划和范围，预览阶段、步数及必需 Mock，不启动浏览器或消耗尝试次数")
  .option("--summary", "仅返回批次计数、前 20 个未完成目标及完整报告路径")
  .option("--foreground", "无现有服务时在当前进程补采，结束即释放端口")
  .action(async (options: { session: string; planFile: string; foreground?: boolean; summary?: boolean; dryRun?: boolean }, command) => {
    const projectRoot = projectOf(command);
    const plans = await interactionPlans(options, undefined, true);
    process.chdir(projectRoot);
    const store = await StateStore.open(projectRoot);
    try {
      if (options.dryRun) {
        const preview = previewRunPlans(store, options.session, plans);
        output(command, "capture", { sessionId: options.session, dryRun: true, plans: preview });
        return;
      }
      const batch = prepareRunPlans(store, options.session, plans);
      const foreground = batch.some(item => !["captured", "skipped"].includes(item.initialStatus))
        ? await ensureBatchService(projectRoot, options.session, options.foreground) : undefined;
      let execution;
      try {
        execution = await executeRunPlans(store, projectRoot, options.session, batch, { reportPaths: true });
      } finally { await foreground?.close(); }
      const { artifacts, remaining } = refreshArtifacts(store, options.session);
      const { batch: report, interactions } = execution;
      output(command, "capture", {
        sessionId: options.session, artifacts, remaining, status: store.status(options.session),
        batch: options.summary && report ? { ...report, unresolvedKeys: report.unresolvedKeys.slice(0, 20), recoveredKeys: undefined } : report,
        interactions: options.summary ? undefined : interactions,
      });
    } finally { store.close(); }
  });

program.command("artifacts")
  .description("刷新并定位会话产物，默认使用最近的会话")
  .option("--session <id>", "指定会话")
  .option("--list", "列出本项目全部采集会话和独立导入报告")
  .option("--verify", "逐张核对已采集原图的路径、PNG 格式和 SHA-256")
  .option("--restore-from <html>", "从指定 HTML 按原图哈希恢复本会话缺失的 PNG 并校验，须指定 --session")
  .option("--summary", "仅返回会话计数、最新路径和至多 20 个待处理词条及校验示例")
  .action(async (options: { session?: string; list?: boolean; verify?: boolean; restoreFrom?: string; summary?: boolean }, command) => {
    if (options.list && (options.session || options.verify || options.restoreFrom || options.summary)) {
      throw new Error("--list 不能与 --session、--verify、--restore-from 或 --summary 同时使用");
    }
    if (options.restoreFrom !== undefined && (!options.session || !options.restoreFrom)) {
      throw new Error("恢复原图需要显式指定 --session 和 --restore-from <html>");
    }
    const projectRoot = projectOf(command);
    const stateRoot = resolveStateRoot(projectRoot);
    if (!options.session && !options.verify && !existsSync(join(stateRoot, "state.sqlite")) &&
      !existsSync(join(legacyStateRoot(projectRoot), "state.sqlite"))) {
      output(command, "artifacts", { stateRoot, sessions: [], reports: importReports(stateRoot) });
      return;
    }
    const store = await StateStore.open(projectRoot);
    try {
      if (options.list) {
        output(command, "artifacts", { stateRoot, sessions: store.artifactSessions(), reports: importReports(stateRoot) });
        return;
      }
      const id = options.session ?? String(store.latestSession()?.id ?? "");
      if (!id) {
        if (options.verify) throw new Error("项目中没有可校验的采集会话");
        output(command, "artifacts", { stateRoot, sessions: [], reports: importReports(stateRoot) });
        return;
      }
      const result = refreshArtifacts(store, id);
      const verification = options.verify || options.restoreFrom ? await verifyArtifacts(store, id, options.restoreFrom) : undefined;
      output(command, "artifacts", options.summary ? artifactSummary(result, verification) : { ...result, verification });
    } finally { store.close(); }
  });

program.command("finalize")
  .description("收尾 Agent 队列：无源码/仅非视觉词条留空，其余交给人工兜底")
  .requiredOption("--session <id>")
  .action(async (options: { session: string }, command) => {
    const store = await StateStore.open(projectOf(command));
    try {
      const settled = store.finalizeUnresolved(options.session);
      refreshArtifacts(store, options.session);
      output(command, "finalize", {
        settled: {
          skippedNoSource: settled.skippedNoSource.length,
          skippedNonVisual: settled.skippedNonVisual.length,
          needsManual: settled.needsManual.length,
          deadKeys: settled.deadKeys.length,
        },
        deadKeys: settled.deadKeys,
        keys: settled,
        status: store.status(options.session),
      });
    } finally {
      store.close();
    }
  });

const agent = program.command("agent").description("由 Agent/Skill 消费的严格任务协议");
agent.command("next")
  .requiredOption("--session <id>")
  .action(async (options: { session: string }, command) => {
    const store = await StateStore.open(projectOf(command));
    const session = store.session(options.session);
    if (!session) throw new Error(`Session does not exist: ${options.session}`);
    const deadlineAt = typeof session.deadline_at === "string" ? session.deadline_at : undefined;
    const remainingSeconds = deadlineAt ? Math.max(0, Math.floor((Date.parse(deadlineAt) - Date.now()) / 1_000)) : undefined;
    const deadlineReached = remainingSeconds === 0;
    const saturatedRoutes = store.saturatedRoutes(options.session);
    const task = deadlineReached ? undefined : store.nextInteractiveAgentTask(options.session);
    const requiresInteraction = !!task && saturatedRoutes.includes(preferredAgentRoute(task) ?? "/");
    const routeBatch = task ? store.agentRouteBatch(options.session, task) : undefined;
    const remainingKeys = task ? undefined : store
      .listTaskSummaries(options.session, ["pending", "running", "needs_agent", "needs_manual", "failed"])
      .map(item => item.keyPath);
    const status = store.status(options.session); store.close();
    if (routeBatch) {
      const hints = await discoverScenarioSources(projectOf(command), routeBatch.tasks.map(item => item.keyPath));
      for (const item of routeBatch.tasks) item.locations = hints.get(item.keyPath) ?? [];
      routeBatch.sourceFiles = [...new Set([...hints.values()].flat().map(hit => hit.file))];
    }
    output(command, "agent.next", {
      artifacts: status.artifacts,
      done: !task,
      reason: deadlineReached ? "deadline_reached" : !task ? "queue_empty" : undefined,
      deadlineAt,
      remainingSeconds,
      saturatedRoutes,
      requiresInteraction,
      remainingKeys,
      guidance: task || remainingKeys?.length ? [
        "全力自动采集范围内的每个词条。遵守用户指定的截止时间和停止要求，不越权、不触发真实写入。",
        task
          ? "结合 locations 追踪入口和渲染条件，用 agent execute --plan-file 执行计划。"
          : `${deadlineReached ? "本轮工具时限已到" : "Agent 队列已空"}，仍有词条未采集。若用户未要求停止且未到用户硬截止，核对 status，等自动任务结束后在原会话按 remainingKeys 逐条用 manual capture --session <id> --key <key> --plan-file <file> 补采。`,
        "从 artifacts.manifest 的全部 remainingKeys 按入口和数据条件分组，选择仍缺图的深层目标。数十步路径用 stage 连续执行，先用 capture --session <id> --dry-run --plan-file - 预检，再去掉 --dry-run 批量执行。每阶段只放本段触发的 mocks，切换前采同屏词条，主目标在末段采集。分阶段计划会拦截页面上未匹配的 HTTP 写请求。",
        "先检查请求封装。浏览器网络用默认 http，函数式 Axios 适配器用 transport=axios 并指定 method，纯本地状态要按组件实际事件操作。按接口结构分批构造 mocks，拆解复杂路径，用 explore、waitForLocator、drag、wheel、clickAt 逐层进入。拖动中才显示的提示用 mouseDown → mouseMove → waitForKey → capture → mouseUp，截图后再松手。",
        "悬停、弹窗、焦点和短暂提示在消失前用 waitForKey → capture 保存主图。可配对使用 focus/blur、keyDown/keyUp。加载文案用延迟 Mock 配合 waitForMockPending → waitForKey → capture → waitForMock。",
        "剪贴板场景用 setClipboard 预置脱敏文本或富文本，paste 触发真实粘贴。可用 copy 或点击页面复制按钮，再用 waitForClipboard 等待复制完成。同一计划内完成复制和粘贴，提示出现后立即 capture。",
        "检查 batch.newCaptures 和整个会话剩余词条。失败时用 details.stageId、failedStep、missingMockIds、requests、mockHits、targetState、visibleKeys、locatorState 定位第一个不满足的条件，复用已验证的步骤，修正数据或路径后重试。只认可真实可见的中文目标 Marker。仅在确实受阻或用户要求停止、截止时，逐条说明已尝试的方法、失败依据和所缺条件。",
      ].join("") : undefined,
      task,
      routeBatch,
      status,
    });
  });
agent.command("submit")
  .requiredOption("--session <id>")
  .requiredOption("--task <id>")
  .requiredOption("--plan-file <file>")
  .action(async (options: { session: string; task: string; planFile: string }, command) => {
    const plan = (await interactionPlans(options))[0]!;
    const store = await StateStore.open(projectOf(command));
    const task = store.task(options.task);
    if (!task || task.sessionId !== options.session) throw new Error(`任务不属于会话：${options.task}`);
    if (plan.targetKey !== task.keyPath) throw new Error(`计划目标 ${plan.targetKey} 与任务 ${task.keyPath} 不一致`);
    try {
      store.savePlan(task.id, plan);
      const planFile = archivePlan(store, options.session, plan);
      output(command, "agent.submit", { accepted: true, taskId: task.id, plan, planFile });
    } finally { store.close(); }
  });
withInteractions(agent.command("execute"))
  .requiredOption("--session <id>")
  .option("--task <id>")
  .option("--key <keyPath>")
  .action(async (options: InteractionOptions & { session: string; task?: string; key?: string }, command) => {
    if (Boolean(options.task) === Boolean(options.key)) throw new Error("请提供 --task 或 --key 中的一个");
    const projectRoot = projectOf(command);
    const store = await StateStore.open(projectRoot);
    const task = options.task ? store.task(options.task) : store.taskByKey(options.session, options.key!);
    store.close();
    if (!task || task.sessionId !== options.session) throw new Error(`任务不属于会话：${options.task ?? options.key}`);
    const [explicit] = await interactionPlans(options, task.keyPath);
    if (!explicit && !task.plan) throw new Error("请提供 --click、--hover 或 --plan-file，或先提交 TriggerPlan");
    const plan = withTaskRoute(explicit ?? parseTriggerPlan(task.plan), task);
    await ensureSessionService(projectRoot, options.session);
    const result = await callService(projectRoot, "/api/agent/execute", { method: "POST", body: JSON.stringify({ taskId: task.id, plan }) });
    output(command, "agent.execute", result);
  });

const manual = program.command("manual").description("打开人工兜底队列并监听目标 key");
manual.command("open")
  .description("在无头浏览器中监听目标 Key，出现后自动截图。需要点击或悬停时使用 manual capture")
  .requiredOption("--session <id>")
  .option("--key <keyPath>")
  .option("--route <path>")
  .action(async (options: { session: string; key?: string; route?: string }, command) => {
    const projectRoot = projectOf(command);
    const store = await StateStore.open(projectRoot);
    const task = options.key ? store.taskByKey(options.session, options.key) : (store.nextTask(options.session, ["needs_manual", "needs_agent", "failed"]));
    store.close();
    if (!task && options.key) throw new Error(`会话中不存在词条：${options.key}`);
    if (!task) { output(command, "manual.open", { done: true }); return; }
    await ensureSessionService(projectRoot, options.session);
    const listening = await callService(projectRoot, "/api/manual/open", { method: "POST", body: JSON.stringify({ sessionId: options.session, keyPath: task.keyPath, route: options.route }) });
    const descriptor = await readServiceDescriptor(projectRoot);
    output(command, "manual.open", { done: false, studioUrl: descriptor.studioUrl, ...listening as object });
  });

withInteractions(manual.command("capture"))
  .description("立即验证目标 Key 并保存高亮截图，无需 Studio")
  .requiredOption("--session <id>")
  .requiredOption("--key <keyPath>")
  .action(async (options: InteractionOptions & { session: string; key: string }, command) => {
    const projectRoot = projectOf(command);
    const [plan] = await interactionPlans(options, options.key);
    const store = await StateStore.open(projectRoot);
    const task = store.taskByKey(options.session, options.key);
    store.close();
    if (!task) throw new Error(`会话中不存在词条：${options.key}`);
    if (task.status === "captured") {
      output(command, "manual.capture", { taskId: task.id, keyPath: task.keyPath, captured: true, reused: true });
      return;
    }
    await ensureSessionService(projectRoot, options.session);
    const result = await callService(projectRoot, "/api/manual/capture", {
      method: "POST", body: JSON.stringify({ sessionId: options.session, keyPath: task.keyPath, plan }),
    });
    output(command, "manual.capture", result);
  });

program.command("export")
  .description("导出中文、英文、Key Path 三列回稿 Excel 和带原图的离线 HTML")
  .requiredOption("--session <id>")
  .option("--output <file>", "Excel 输出路径，默认在会话的 exports 目录，同时生成同名 HTML")
  .option("--key <keyPath...>", "只导出指定的完整 Key Path，可重复")
  .action(async (options: { session: string; output?: string; key?: string[] }, command) => {
    const projectRoot = projectOf(command);
    const store = await StateStore.open(projectRoot);
    try {
      output(command, "export", {
        ...await exportSessionFiles(store, options.session, options.output, options.key),
        artifacts: sessionArtifacts(dirname(store.databasePath), options.session),
        sessionId: options.session, scope: options.key ? "subset" : "session",
      });
    } finally { store.close(); }
  });

program.command("import")
  .description("按当前中文语言包校验回稿，默认只预检，无需 init、浏览器或历史会话")
  .requiredOption("--file <file>", "英文回稿 .xlsx")
  .option("--session <id>", "额外核对采集会话的 Key 范围、源文和 JSON 路径")
  .option("--locale-root <dir...>", "限定当前项目内语言包所在目录，默认用配置或自动发现")
  .option("--key <keyPath...>", "仅导入指定词条，缺失则中止")
  .option("--dry-run", "仅生成校验报告，不写语言包")
  .option("--apply", "校验通过后应用全部有效翻译并集中备份")
  .option("--preview-id <id>", "写入前核对上次预检的回稿和语言包版本")
  .option("--summary", "仅输出汇总、前 20 个问题和前 5 项差异，完整结果保存在 reportPath")
  .action(async (options: { file: string; session?: string; localeRoot?: string[]; key?: string[];
    dryRun?: boolean; apply?: boolean; previewId?: string; summary?: boolean }, command) => {
    if (options.dryRun && options.apply) throw new Error("--dry-run 和 --apply 不能同时使用");
    if (options.previewId !== undefined && !options.apply) throw new Error("--preview-id 需要与 --apply 一起使用");
    const projectRoot = projectOf(command);
    const session = options.session ? { store: await StateStore.open(projectRoot), id: options.session } : undefined;
    try {
      const report = await runImport({ projectRoot, session, file: options.file, apply: options.apply,
        keys: options.key, roots: options.localeRoot, previewId: options.previewId });
      const data = options.summary ? summarizeImport(report) : report;
      if (options.apply && !report.applied) {
        const message = report.issues.find(issue => issue.fatal)?.message ?? "回稿校验未通过";
        const result = commandFailure("import", { code: "import_blocked", message, details: data, retryable: false });
        process.stderr.write(command.optsWithGlobals().json ? JSON.stringify(result) + "\n" : JSON.stringify(data, null, 2) + "\n");
        process.exitCode = 1;
      } else output(command, "import", data);
    } finally { session?.store.close(); }
  });

program.command("stop")
  .description("停止后台服务")
  .option("--session <id>", "只停止匹配的会话，避免终止其他执行者的服务")
  .action(async (options: { session?: string }, command) => {
    const projectRoot = projectOf(command);
    let descriptor: ServiceDescriptor;
    try { descriptor = await readServiceDescriptor(projectRoot); }
    catch {
      await retireStaleDescriptor(projectRoot);
      output(command, "stop", { stopped: false, alreadyStopped: true });
      return;
    }
    if (options.session && descriptor.sessionId !== options.session) {
      throw new Error(`拒绝停止另一活动会话：${descriptor.sessionId}`);
    }
    try {
      const accepted = await callService<{ stopping: boolean; sessionId: string }>(projectRoot, "/api/shutdown", {
        method: "POST",
        body: "{}",
        signal: AbortSignal.timeout(5_000),
      });
      const deadline = Date.now() + 15_000;
      let alive = true;
      while (Date.now() < deadline) {
        try {
          await callService(projectRoot, "/api/health", { signal: AbortSignal.timeout(750) });
          await new Promise((done) => setTimeout(done, 150));
        } catch { alive = false; break; }
      }
      if (!alive) await removeDescriptorIfMatches(projectRoot, descriptor);
      output(command, "stop", { stopped: !alive, stopping: alive, accepted: accepted?.stopping === true, pid: descriptor.pid, sessionId: descriptor.sessionId });
    } catch (error) {
      let alive = false;
      try {
        await callService(projectRoot, "/api/health", { signal: AbortSignal.timeout(1_500) });
        alive = true;
      } catch { /* The descriptor is stale or the service has exited. */ }
      if (alive) {
        output(command, "stop", { stopped: false, shutdownFailed: true, pid: descriptor.pid, warning: error instanceof Error ? error.message : String(error) });
      } else {
        // A stale descriptor is safe to retire, but its PID is never signalled:
        // PID reuse could otherwise terminate an unrelated local process.
        await closeDescriptorSession(projectRoot, descriptor);
        await removeDescriptorIfMatches(projectRoot, descriptor);
        output(command, "stop", { stopped: false, staleDescriptor: true, pid: descriptor.pid, warning: error instanceof Error ? error.message : String(error) });
      }
    }
  });

program.parseAsync().catch((error) => {
  const commandName = program.args.join(".") || "collect-i18n";
  const result = commandFailure(commandName, {
    code: error instanceof ServicePlanError ? error.code : "command_failed",
    details: error instanceof ServicePlanError ? error.details : undefined,
    message: error instanceof Error ? error.message : String(error), retryable: false,
  });
  const json = process.argv.includes("--json");
  process.stderr.write(json ? `${JSON.stringify(result)}\n` : `${result.error.message}\n`);
  process.exitCode = 1;
});
