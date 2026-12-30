import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { discoverLocaleSettings } from "@collect-i18n/analyzer";
import { jsonInput } from "./input.js";
import { LocaleSettingsSchema, ProjectConfigSchema, type LocaleSettings, type ProjectConfig } from "@collect-i18n/core";

export const CONFIG_DIRECTORY = ".collect-i18n";
export const CONFIG_FILE = "config.json";

export function configPath(projectRoot: string): string {
  return join(resolve(projectRoot), CONFIG_DIRECTORY, CONFIG_FILE);
}

async function exists(file: string): Promise<boolean> {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

async function canBindLocalPort(port: number): Promise<boolean> {
  return await new Promise<boolean>((resolveAvailable) => {
    const server = createServer();
    server.unref();
    server.once("error", () => resolveAvailable(false));
    server.listen({ host: "127.0.0.1", port, exclusive: true }, () => {
      server.close(() => resolveAvailable(true));
    });
  });
}

/**
 * Select a predictable local Vite port without attaching to an unrelated app.
 * At launch Vite may bind a later port if the initial choice is occupied.
 */
export async function findAvailablePort(preferredPort = 5173, attempts = 100): Promise<number> {
  for (let port = preferredPort; port < preferredPort + attempts; port += 1) {
    if (await canBindLocalPort(port)) return port;
  }
  throw new Error(`No available local port in ${preferredPort}-${preferredPort + attempts - 1}`);
}

export async function createDefaultConfig(projectRootInput: string): Promise<ProjectConfig> {
  const projectRoot = resolve(projectRootInput);
  const appPort = await findAvailablePort();
  const { localeCookie, localeStorage } = await discoverLocaleSettings(projectRoot);
  return ProjectConfigSchema.parse({
    version: 1,
    projectRoot,
    stateDirectory: CONFIG_DIRECTORY,
    locales: { source: "zh-cn", target: "en-us", roots: ["src"] },
    app: {
      baseUrl: `http://127.0.0.1:${appPort}`,
      workingDirectory: projectRoot,
      healthPath: "/",
    },
    browser: {
      locale: "zh-CN",
      cookies: localeCookie ? [localeCookie] : [],
      localeCookie,
      localeStorage: localeStorage.length ? localeStorage : undefined,
    },
    instrumentation: { enabled: true, devOnly: true },
  });
}

export async function saveConfig(config: ProjectConfig): Promise<string> {
  const parsed = ProjectConfigSchema.parse(config);
  const file = configPath(parsed.projectRoot);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(parsed, null, 2)}\n`, "utf8");
  return file;
}

export async function loadConfig(projectRoot: string): Promise<ProjectConfig> {
  const file = configPath(projectRoot);
  try {
    const config = ProjectConfigSchema.parse(JSON.parse(await readFile(file, "utf8")));
    // Older init versions wrote headless:false. Reflect the current capture
    // mode in memory while leaving the user's file untouched.
    config.browser.headless = true;
    // A copied config can still point at the original checkout. The selected
    // worktree owns the session and must provide the application's Composer.
    const savedRoot = config.projectRoot;
    config.projectRoot = resolve(projectRoot);
    if (savedRoot !== config.projectRoot) {
      const cwd = config.app.workingDirectory;
      if (cwd === savedRoot || (cwd && isAbsolute(savedRoot) && isAbsolute(cwd) && relative(savedRoot, cwd) === "")) {
        config.app.workingDirectory = config.projectRoot;
      }
      if (isAbsolute(savedRoot) && isAbsolute(config.i18n.module)) {
        const modulePath = relative(savedRoot, config.i18n.module);
        if (modulePath && !isAbsolute(modulePath) && modulePath !== ".." && !modulePath.startsWith(`..${sep}`)) {
          config.i18n.module = join(config.projectRoot, modulePath);
        }
      }
    }
    return config;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`项目尚未初始化或配置无效：${file}\n${message}`);
  }
}

export async function readLocaleSettings(file?: string): Promise<LocaleSettings | undefined> {
  if (file === undefined) return;
  const source = await jsonInput(file, 16_384);
  try {
    return LocaleSettingsSchema.parse(JSON.parse(source));
  } catch {
    // Parser messages may include literal values. Never echo them.
    throw new Error("--locale-file 格式无效。仅支持 localeCookie 或 localeStorage，请使用非敏感的语言键和简短语言值");
  }
}

/** A session override describes the entire language preference, without
 * editing project files or importing generic cookies from a browser. */
function applyLocaleSettings(browser: ProjectConfig["browser"], settings: LocaleSettings) {
  const cookies = browser.cookies.filter(item =>
    item.name !== settings.localeCookie?.name &&
    !(item.name === browser.localeCookie?.name && item.value === browser.localeCookie.value));
  return { ...browser, cookies, localeCookie: settings.localeCookie, localeStorage: settings.localeStorage };
}

export async function resolveBrowserSettings(config: ProjectConfig, settings?: LocaleSettings,
  discovered?: Awaited<ReturnType<typeof discoverLocaleSettings>>): Promise<ProjectConfig["browser"]> {
  if (settings) return applyLocaleSettings(config.browser, settings);
  const browser = { ...config.browser };
  if (config.locales.source === "zh-cn" && (browser.localeCookie === undefined || browser.localeStorage === undefined)) {
    const { localeCookie, localeStorage } = discovered ?? await discoverLocaleSettings(config.projectRoot);
    if (localeCookie && !browser.cookies.some(cookie => cookie.name === localeCookie.name)) {
      browser.localeCookie ??= localeCookie;
    }
    if (localeStorage.length) browser.localeStorage ??= localeStorage;
  }
  return browser;
}

/** Include the project-relative read/write sites, never the stored values. */
export async function localePreflight(projectRoot: string, override?: LocaleSettings) {
  const config = await exists(configPath(projectRoot))
    ? await loadConfig(projectRoot) : ProjectConfigSchema.parse({ projectRoot });
  const detected = await discoverLocaleSettings(projectRoot);
  const settings = await resolveBrowserSettings(config, override, detected);
  return {
    browserLocale: settings.locale,
    localeCookie: settings.localeCookie?.name,
    localeCookieSources: settings.localeCookie?.name === detected.localeCookie?.name ? detected.localeCookieSources : undefined,
    localeStorage: (settings.localeStorage ?? []).map(({ area, name }) => ({ area, name })),
  };
}

export interface DoctorCheck {
  id: string;
  label: string;
  ok: boolean;
  required: boolean;
  detail: string;
}

export async function doctorProject(projectRootInput: string): Promise<{ projectRoot: string; ready: boolean; checks: DoctorCheck[] }> {
  const projectRoot = resolve(projectRootInput);
  const checks: DoctorCheck[] = [];
  const fileChecks: Array<[string, string, boolean]> = [
    ["package", "package.json", true],
    ["vite", "vite.config", false],
    ["source", "src", true],
    ["config", join(CONFIG_DIRECTORY, CONFIG_FILE), false],
  ];
  for (const [id, relativeFile, required] of fileChecks) {
    let ok = false;
    let found = relativeFile;
    if (id === "vite") {
      const candidates = ["vite.config.ts", "vite.config.js", "vite.config.mts", "vite.config.mjs", "vite.config.cts", "vite.config.cjs"];
      const match = await Promise.all(candidates.map(async (candidate) => [candidate, await exists(join(projectRoot, candidate))] as const));
      found = match.find(([, present]) => present)?.[0] ?? candidates.join(" / ");
      ok = match.some(([, present]) => present);
    } else {
      ok = await exists(join(projectRoot, relativeFile));
    }
    checks.push({ id, label: relativeFile, ok, required,
      detail: ok ? found : id === "vite" ? "未指定 Vite 配置，使用项目 Vite 默认配置" : `未找到 ${found}` });
  }

  try {
    const manifest = JSON.parse(await readFile(join(projectRoot, "package.json"), "utf8")) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
    const dependencies = { ...manifest.dependencies, ...manifest.devDependencies };
    const fromProject = createRequire(join(projectRoot, "package.json"));
    for (const name of ["vue", "vite", "vue-i18n", "element-plus"]) {
      let installed: string | undefined;
      try { installed = fromProject.resolve(name); } catch { /* A static scan can still use declared dependencies. */ }
      checks.push({ id: `dependency:${name}`, label: name, ok: Boolean(installed || dependencies[name]),
        required: name === "vue" || name === "vite", detail: dependencies[name] ?? installed ?? "未声明且无法从项目解析" });
      if (dependencies[name] && !installed) checks.push({ id: `resolution:${name}`, label: name, ok: false,
        required: false, detail: "项目已声明依赖，但当前工作树无法解析，请检查工作树依赖路径" });
    }
  } catch {
    const pkg = checks.find(check => check.id === "package");
    if (pkg?.ok) { pkg.ok = false; pkg.detail = "package.json 不是有效的 JSON"; }
  }

  const [major, minor] = process.versions.node.split(".").map(Number);
  checks.push({ id: "node", label: "Node.js >= 22.13", ok: major > 22 || (major === 22 && minor >= 13), required: true, detail: process.version });
  return { projectRoot, ready: checks.every((check) => !check.required || check.ok), checks };
}
