#!/usr/bin/env node
import { existsSync } from "node:fs";
import { access, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Command } from "commander";
import { analyzeProject, discoverLocaleFiles, discoverScenarioSources } from "@collect-i18n/analyzer";
import { commandFailure, commandSuccess, type LocaleSettings, type ProjectConfig } from "@collect-i18n/core";
import { importTranslationWorkbook } from "@collect-i18n/excel";
import { archivePlan, exportSessionFiles, importReports, refreshArtifacts } from "./artifacts.js";
import { resolveStateRoot, sessionArtifacts } from "./state-root.js";
import { browserLaunchOptions, parseTriggerPlan, playwrightModule } from "@collect-i18n/runner";
import { configPath, createDefaultConfig, doctorProject, loadConfig, localePreflight, readLocaleSettings, saveConfig } from "./config.js";
import { callService, readServiceDescriptor, serviceDescriptorPath, ServicePlanError, type ServiceDescriptor } from "./service-client.js";
import { LocalService } from "./service.js";
import { hasLiveServiceLock } from "./service-lock.js";
import { BackgroundStartError, launchBackground, removeDescriptorIfMatches } from "./background-service.js";
import { buildServeCommand } from "./service-command.js";
import { preferredAgentRoute, StateStore } from "./store.js";
import { executeRunPlans, interactionPlans, withInteractions, withTaskRoute, type InteractionOptions } from "./interactions.js";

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
  });
}

async function findEnglishRoot(config: ProjectConfig): Promise<string> {
  const files = await discoverLocaleFiles({ projectRoot: config.projectRoot, roots: config.locales.roots });
  const directories = [...new Set(files.filter((file) => file.locale === "en-us").map((file) => file.localeDirectory))];
  if (directories.length === 1) return directories[0]!;
  if (directories.length > 1) throw new Error(`检测到多个 en-us 语言包目录，请在项目配置中缩小 locales.roots：${directories.join(", ")}`);
  const chineseFile = files.find((file) => file.locale === "zh-cn");
  if (chineseFile) {
    return chineseFile.namespace === ""
      ? chineseFile.localeDirectory
      : join(dirname(chineseFile.localeDirectory), "en-us");
  }
  throw new Error("未找到 zh-cn 或 en-us 语言包目录");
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
  opts: { foreground?: boolean; key?: string[]; planKeys: string[]; localeSettings?: LocaleSettings },
): Promise<{ descriptor: ServiceDescriptor; config: ProjectConfig; reused: boolean; foreground: boolean; sessionId: string }> {
  const existing = await descriptorAlive(projectRoot);
  if (existing) {
    if (opts.localeSettings) throw new Error("采集服务运行中，不能替换会话语言设置");
    await checkScope(projectRoot, existing.sessionId, opts.key);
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
  const config = await pathExists(configPath(projectRoot))
    ? await loadConfig(projectRoot)
    : await createDefaultConfig(projectRoot);
  if (!await pathExists(configPath(projectRoot))) await saveConfig(config);
  if (!config.instrumentation.enabled) throw new Error("运行时采集要求 instrumentation.enabled=true，请修改 .collect-i18n/config.json");

  const analysis = await analyze(config);
  const catalog = new Set(analysis.catalog.keys.map(key => key.keyPath));
  for (const key of opts.planKeys) {
    if (!catalog.has(key)) throw new Error(`交互计划包含未知词条：${key}`);
  }
  const store = await StateStore.open(projectRoot);
  let sessionId: string;
  try {
    const projectId = store.syncProject(projectRoot, config, analysis);
    sessionId = store.createSession(projectId, config.app.baseUrl, undefined, opts.key, opts.localeSettings);
    store.inheritPlans(sessionId, projectId);
  } finally { store.close(); }
  if (!opts.foreground) {
    try {
      return { descriptor: await startBackground(projectRoot, sessionId), config, reused: false, foreground: false, sessionId };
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
    config, reused: false, foreground: true, sessionId };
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
  .version("0.20.0")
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
  .option("--output <file>", "Excel 输出路径，同目录同时生成同名 HTML")
  .option("--locale-file <file>", "使用按目标项目构造的语言设置 JSON，仅作用于本会话")
  .option("--key <keyPath...>", "只采集指定的完整 Key Path，可重复")
  .option("--deadline-minutes <minutes>", "完整工作流截止时间", "120")
  .option("--deterministic-timeout-minutes <minutes>", "等待静态队列的最长时间(默认 max(15, ceil(词条数/60)) 自适应)")
  .option("--foreground", "在当前进程中运行采集服务(调试/受限环境用，替代后台守护进程)")
  .action(async (options: InteractionOptions & { localeFile?: string; output?: string; key?: string[]; deadlineMinutes: string; deterministicTimeoutMinutes?: string; foreground?: boolean }, command) => {
    const workflowStartedAt = Date.now();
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
    const workflow = await prepareWorkflow(projectRoot, { foreground: options.foreground, key: options.key, planKeys, localeSettings });
    let foregroundService: LocalService | undefined;
    if (workflow.foreground) {
      const service = new LocalService({
        config: workflow.config,
        sessionId: workflow.sessionId,
        studioDirectory,
        onShutdownRequest: async () => {
          await removeDescriptorIfMatches(projectRoot, workflow.descriptor).catch(() => undefined);
        },
      });
      try {
        const started = await service.start();
        workflow.descriptor = {
          pid: process.pid,
          projectRoot,
          sessionId: workflow.sessionId,
          ...started,
          startedAt: new Date().toISOString(),
        };
        await writeDescriptor(projectRoot, workflow.descriptor);
        foregroundService = service;
      } catch (error) {
        await service.stop().catch(() => undefined);
        const failedStore = await StateStore.open(projectRoot);
        try { failedStore.closeSession(workflow.sessionId, "failed"); } finally { failedStore.close(); }
        throw error;
      }
    }
    const finishForeground = async () => {
      if (!foregroundService) return;
      try { await foregroundService.stop(); }
      finally { await removeDescriptorIfMatches(projectRoot, workflow.descriptor); }
      foregroundService = undefined;
    };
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
      let exported, interactions, status;
      try {
        const archived = plans.map(plan => {
          const task = store.taskByKey(workflow.sessionId, plan.targetKey);
          return archivePlan(store, workflow.sessionId, task ? withTaskRoute(plan, task) : plan);
        });
        interactions = initial.deterministicWaitTimedOut || initial.serviceInterrupted
          ? plans.map((plan, i) => ({ keyPath: plan.targetKey, status: "deferred", planFile: archived[i] }))
          : await executeRunPlans(store, projectRoot, workflow.sessionId, plans, deadlineAt);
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
        await finishForeground();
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
        }
        finally { finalStore.close(); }
      }
      output(command, "run", {
        sessionId: workflow.descriptor.sessionId,
        artifacts: sessionArtifacts(resolveStateRoot(projectRoot), workflow.sessionId),
        studioUrl: workflow.foreground ? undefined : workflow.descriptor.studioUrl,
        foreground: workflow.foreground,
        interactions,
        appUrl: workflow.descriptor.appUrl,
        reused: workflow.reused,
        deadlineAt,
        nextAction,
        status,
        workbook: exported,
      });
    } finally {
      await finishForeground();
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

program.command("artifacts")
  .description("刷新并定位会话产物，默认使用最近的会话")
  .option("--session <id>", "指定会话")
  .option("--list", "列出本项目全部采集会话和独立导入报告")
  .action(async (options: { session?: string; list?: boolean }, command) => {
    const projectRoot = projectOf(command);
    const stateRoot = resolveStateRoot(projectRoot);
    const store = await StateStore.open(projectRoot);
    try {
      if (options.list) {
        output(command, "artifacts", { stateRoot, sessions: store.artifactSessions(), reports: importReports(stateRoot) });
        return;
      }
      const id = options.session ?? String(store.latestSession()?.id ?? "");
      if (!id) {
        output(command, "artifacts", { stateRoot, sessions: [], reports: importReports(stateRoot) });
        return;
      }
      output(command, "artifacts", refreshArtifacts(store, id));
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
        "按接口结构分批构造 mocks，拆解复杂路径，用 explore、waitForLocator、drag、wheel、clickAt 逐层进入。拖动中才显示的提示用 mouseDown → mouseMove → waitForKey → capture → mouseUp，截图后再松手。",
        "悬停、弹窗、焦点和短暂提示在消失前用 waitForKey → capture 保存主图。可配对使用 focus/blur、keyDown/keyUp。加载文案用延迟 Mock 配合 waitForMockPending → waitForKey → capture → waitForMock。",
        "剪贴板场景用 setClipboard 预置脱敏文本或富文本，paste 触发真实粘贴。可用 copy 或点击页面复制按钮，再用 waitForClipboard 等待复制完成。同一计划内完成复制和粘贴，提示出现后立即 capture。",
        "失败时检查 details.failedStep、requests、mockHits，修正数据或路径后重试。只认可真实可见的中文目标 Marker。仅在确实受阻或用户要求停止、截止时，逐条说明已尝试的方法、失败依据和所缺条件。",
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
    const plan = parseTriggerPlan(JSON.parse(await readFile(resolve(options.planFile), "utf8")));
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
  .description("校验回稿并按 Key Path 写入 en-us JSON")
  .requiredOption("--file <file>")
  .option("--session <id>")
  .option("--dry-run", "仅校验，不写入", true)
  .option("--apply", "应用有效翻译")
  .action(async (options: { file: string; session?: string; apply?: boolean }, command) => {
    const projectRoot = projectOf(command); const config = await loadConfig(projectRoot); const englishRoot = await findEnglishRoot(config);
    const store = await StateStore.open(projectRoot); const sessionId = options.session ?? String(store.latestSession()?.id ?? "");
    if (!sessionId) throw new Error("没有可用于匹配 Key Path 的会话索引");
    const catalog = store.localeCatalog(sessionId, englishRoot); store.close();
    output(command, "import", await importTranslationWorkbook({ workbookPath: resolve(options.file), catalog, englishRoot, apply: options.apply === true, backup: true }));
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
