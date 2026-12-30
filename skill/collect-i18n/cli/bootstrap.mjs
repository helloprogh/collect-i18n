#!/usr/bin/env node
// The packaged CLI loads playwright-core only for browser sessions. Keep
// setup here so a detached daemon inherits the same absolute module URL.
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const bootstrapDir = dirname(fileURLToPath(import.meta.url));
const moduleEnv = "COLLECT_I18N_PLAYWRIGHT_MODULE";
const readJson = file => JSON.parse(readFileSync(file, "utf8"));
const isFile = file => statSync(file, { throwIfNoEntry: false })?.isFile();

// Release ZIPs and plugins are self-contained. In the source repository
// reuse the checked-in distribution, without resolving code from the user's
// business project, a global installation, or a different Collect version.
function engineDirectory() {
  if (isFile(join(bootstrapDir, "bin.js"))) return bootstrapDir;
  const repo = resolve(bootstrapDir, "../../..");
  const bundled = join(repo, "plugins/dsh-collect-i18n/cli");
  if (join(repo, "skill/collect-i18n/cli") === bootstrapDir && isFile(join(repo, "pnpm-workspace.yaml")) &&
      isFile(join(repo, "package.json")) && isFile(join(bundled, "package.json")) && isFile(join(bundled, "bin.js"))) {
    const workspace = readJson(join(repo, "package.json"));
    const engine = readJson(join(bundled, "package.json"));
    if (workspace.name === "collect-i18n" && engine.name === "@collect-i18n/skill-cli" &&
        workspace.version && workspace.version === engine.version) return bundled;
  }
  throw new Error("Bundled engine bin.js is missing. Extract the complete Skill ZIP or use a matching Collect I18n checkout.");
}

function parseOptions(argv) {
  const args = [];
  const commands = [];
  let project = process.cwd();
  let driver = process.env[moduleEnv];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") { args.push(...argv.slice(i)); break; }
    if (arg === "--skip-driver-install") continue; // Always offline, retained for existing scripts.
    if (arg === "--playwright-module" || arg.startsWith("--playwright-module=")) {
      driver = arg === "--playwright-module" ? argv[++i] : arg.slice("--playwright-module=".length);
      if (!driver) throw new Error("--playwright-module requires a local absolute path.");
      continue;
    }
    args.push(arg);
    if (arg === "--project" && argv[i + 1]) {
      project = argv[++i];
      args.push(project);
    } else if (arg.startsWith("--project=")) project = arg.slice("--project=".length);
    else if (!arg.startsWith("-")) commands.push(arg);
  }
  const browser = ["run", "start", "serve"].includes(commands[0]);
  // These can restart an interrupted daemon. Reuse already available drivers
  // without installing anything just to contact an existing service.
  const resume = commands[0] === "capture" || (commands[0] === "agent" && commands[1] === "execute") ||
    (commands[0] === "manual" && ["open", "capture"].includes(commands[1]));
  const help = args.some(arg => ["--help", "-h", "--version", "-V"].includes(arg));
  return { args, project: resolve(project), driver, browser: browser && !help, resume: resume && !help };
}

function explicitEntry(value) {
  const file = value.startsWith("file:") ? fileURLToPath(value) : value;
  if (!isAbsolute(file) || !existsSync(file)) {
    throw new Error(`${moduleEnv} / --playwright-module must point to an existing absolute local driver path.`);
  }
  const resolved = realpathSync(file);
  let entry = statSync(resolved).isDirectory() ? join(resolved, "index.mjs") : resolved;
  // require.resolve("playwright-core") returns its CommonJS entry. The engine
  // needs the named chromium export from the package's ESM entry.
  if (basename(entry) === "index.js" && isFile(join(dirname(entry), "index.mjs"))) {
    entry = join(dirname(entry), "index.mjs");
  }
  if (!isFile(entry) || !/\.[cm]?js$/i.test(entry)) throw new Error(`Invalid local Playwright module: ${entry}`);
  return entry;
}

// Older local builds declared a caret range instead of bundling an exact version.
function compatibleEntry(manifest, required) {
  try {
    const { name, version } = readJson(manifest);
    if (name !== "playwright-core" || !/^\d+\.\d+\.\d+$/.test(version)) return;
    if (required.startsWith("^")) {
      const [major, minor, patch] = version.split(".").map(Number);
      const [wanted, minMinor, minPatch] = required.slice(1).split(".").map(Number);
      if (major !== wanted || minor < minMinor || (minor === minMinor && patch < minPatch)) return;
    } else if (version !== required) return;
    const entry = join(dirname(manifest), "index.mjs");
    if (isFile(entry)) return entry;
  } catch { /* Missing/incomplete installs cannot provide the driver. */ }
}

function existingDriver(root, required) {
  // pnpm can keep playwright-core private to playwright or @playwright/test.
  const local = createRequire(join(root, "package.json"));
  for (const packages of [[], ["playwright"], ["@playwright/test", "playwright"]]) {
    try {
      let from = local;
      for (const name of packages) from = createRequire(from.resolve(name + "/package.json"));
      const entry = compatibleEntry(from.resolve("playwright-core/package.json"), required);
      if (entry) return entry;
    } catch { /* Try the next dependency chain. */ }
  }
}

function prepareDriver({ project, driver, resume }, here) {
  if (driver) return explicitEntry(driver);
  const pkg = readJson(join(here, "package.json"));
  if (pkg.bundledDriver) {
    const bundled = compatibleEntry(join(here, "driver/package.json"), pkg.bundledDriver.version);
    if (bundled) return bundled;
    throw new Error("The bundled Playwright driver is missing or incompatible. Extract the complete Skill ZIP or specify --playwright-module.");
  }
  // Legacy layouts may already have a compatible local driver. Never invoke
  // a package manager, download a browser or write to a dependency cache.
  const required = pkg.dependencies?.["playwright-core"];
  if (!/^\^?\d+\.\d+\.\d+$/.test(required) || !/^\d+\.\d+\.\d+$/.test(pkg.version)) {
    throw new Error("Invalid bundled engine version or playwright-core dependency.");
  }
  const cache = resolve(process.env.COLLECT_I18N_CACHE || join(homedir(), ".collect-i18n", "runtime"), pkg.version);
  const existing = existingDriver(project, required) || existingDriver(here, required)
    || compatibleEntry(join(cache, "node_modules/playwright-core/package.json"), required);
  if (existing || resume) return existing;
  throw new Error(`Automatic driver installation disabled. Extract the full Skill or set ${moduleEnv} to a local playwright-core entry.`);
}

try {
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (major < 22 || (major === 22 && minor < 13)) throw new Error("Collect I18n requires Node.js >= 22.13.0.");
  const here = engineDirectory();
  const enginePath = join(here, "bin.js");
  const options = parseOptions(process.argv.slice(2));
  if (options.browser || options.resume) {
    const driver = prepareDriver(options, here);
    if (driver) process.env[moduleEnv] = pathToFileURL(driver).href;
  }
  // One Node process per invocation, including frequent status/agent polling.
  process.argv = [process.execPath, enginePath, ...options.args];
  await import(pathToFileURL(enginePath).href);
} catch (error) {
  console.error(`[collect-i18n] ${error.message}`);
  process.exitCode = 1;
}
