#!/usr/bin/env node
// Packaged-artifact smoke test: the verification chain that unit tests and
// the in-repo e2e cannot cover — install the PACKAGED skill zip the way a
// user does, drive a real workflow against a real project (background
// daemon, Vite, headless Chrome), and validate the JSON protocol and the
// text-only workbook and illustrated HTML. Also tests the DSH tarball and its
// bundled engine from the extracted package.
//
// This chain caught the v0.5.0-v0.6.0 background-daemon regression (node
// parsed node.exe as its entry script) that every other check missed.
//
// Usage:
//   node scripts/packaged-smoke.mjs <skill-zip> <target-project-root>
//        [--deadline-minutes 6] [--deterministic-timeout-minutes 3]

import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repositoryRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const expectedVersion = JSON.parse(readFileSync(join(repositoryRoot, "package.json"), "utf8")).version;

function fail(message) {
  console.error(`[packaged-smoke] FAIL: ${message}`);
  process.exit(1);
}

function parseArgs(argv) {
  const out = { deadline: "6", deterministic: "3" };
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--deadline-minutes") out.deadline = argv[++i];
    else if (arg === "--deterministic-timeout-minutes") out.deterministic = argv[++i];
    else positional.push(arg);
  }
  if (positional.length !== 2) {
    console.error("Usage: node scripts/packaged-smoke.mjs <skill-zip> <target-project-root> [--deadline-minutes N] [--deterministic-timeout-minutes M]");
    process.exit(2);
  }
  out.zip = resolve(positional[0]);
  out.projectRoot = resolve(positional[1]);
  return out;
}

const options = parseArgs(process.argv.slice(2));
if (!existsSync(options.zip)) fail(`skill zip not found: ${options.zip}`);
if (!existsSync(join(options.projectRoot, "package.json"))) fail(`target project not found: ${options.projectRoot}`);

function shellNeeded(command) {
  if (process.platform !== "win32") return false;
  return !command.includes("\\") && !command.includes("/");
}

/** Run a command; on failure print captured output and abort. */
function run(command, args, { capture = false, timeoutMs = 12 * 60 * 1000, cwd = repositoryRoot } = {}) {
  // pnpm exec exposes the actual package-manager script even on Windows
  // installations that deliberately have no global pnpm.cmd shim.
  if (command === "pnpm" && process.env.npm_execpath) {
    args = [process.env.npm_execpath, ...args];
    command = process.execPath;
  }
  const result = spawnSync(command, args, {
    cwd,
    shell: shellNeeded(command),
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
    stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
  });
  if (result.error || result.status !== 0) {
    console.error(result.stdout?.slice?.(-4_000));
    console.error(result.stderr?.slice?.(-4_000));
    fail(`${command} ${args.join(" ")} exited with ${result.status ?? result.error?.message}`);
  }
  return result;
}

/** Run the packaged bootstrap CLI with the stable JSON protocol flags. */
function bootstrap(cliDirectory, args, { timeoutMs, projectRoot = options.projectRoot, env = process.env, nodeArgs = [] } = {}) {
  const bootstrapPath = join(cliDirectory, "bootstrap.mjs");
  if (!existsSync(bootstrapPath)) fail(`packaged bootstrap missing: ${bootstrapPath}`);
  const result = spawnSync(process.execPath, [
    ...nodeArgs, bootstrapPath,
    "--project", projectRoot,
    "--json", "--non-interactive",
    ...args,
  ], {
    cwd: projectRoot, env,
    encoding: "utf8",
    timeout: timeoutMs ?? 12 * 60 * 1000,
    maxBuffer: 64 * 1024 * 1024,
  });
  const stdout = result.stdout ?? "";
  const parsed = (() => {
    const start = stdout.indexOf("{");
    if (start < 0) return undefined;
    try { return JSON.parse(stdout.slice(start)); } catch { return undefined; }
  })();
  if (result.error || result.status !== 0 || !parsed?.ok) {
    console.error(`[packaged-smoke] bootstrap ${args.join(" ")} failed (exit ${result.status ?? result.error?.message}):`);
    console.error((result.stderr ?? "").slice(-4_000));
    console.error(stdout.slice(-4_000));
    fail(`bootstrap ${args[0]} did not return ok:true`);
  }
  return parsed;
}

function verifyStudio(cliDirectory) {
  const manifest = JSON.parse(readFileSync(join(cliDirectory, "package.json"), "utf8"));
  const driver = JSON.parse(readFileSync(join(cliDirectory, "driver/package.json"), "utf8"));
  if (manifest.dependencies || driver.name !== "playwright-core" || driver.version !== manifest.bundledDriver?.version) {
    fail("packaged driver version mismatch or an external runtime dependency");
  }
  for (const file of ["index.mjs", "lib/coreBundle.js", "LICENSE", "NOTICE"]) {
    if (!existsSync(join(cliDirectory, "driver", file))) fail("missing driver file " + file);
  }
  const root = join(cliDirectory, "studio");
  const page = readFileSync(join(root, "index.html"), "utf8");
  const assets = [...page.matchAll(/(?:src|href)="\/(assets\/[^"]+)"/g)].map(match => match[1]);
  if (!assets.some(name => name.endsWith(".js"))) fail("packaged Studio has no client entry");
  for (const asset of assets) {
    if (!existsSync(join(root, asset))) fail(`missing packaged Studio asset: ${asset}`);
  }
}

const workspace = join(tmpdir(), `collect-i18n-smoke-${randomUUID()}`);
const extractedZip = join(workspace, "skill");
const outputWorkbook = join(workspace, "smoke-report.xlsx");
try {
  mkdirSync(extractedZip, { recursive: true });

  // ---------------------------------------------------------------- install
  const zipBytes = statSync(options.zip).size;
  if (zipBytes < 1_000_000) fail(`skill zip suspiciously small (${zipBytes} bytes)`);
  if (process.platform === "win32") {
    const quote = value => "'" + value.replaceAll("'", "''") + "'";
    run(join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"), [
      "-NoProfile", "-NonInteractive", "-Command",
      `$ErrorActionPreference = 'Stop'; Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::ExtractToDirectory(${quote(options.zip)}, ${quote(extractedZip)})`,
    ]);
  } else {
    run("unzip", ["-q", options.zip, "-d", extractedZip]);
  }
  const zipCliDirectory = join(extractedZip, "collect-i18n", "cli");
  verifyStudio(zipCliDirectory);
  const packagedVersion = JSON.parse(readFileSync(join(zipCliDirectory, "package.json"), "utf8")).version;
  if (packagedVersion !== expectedVersion) fail(`packaged engine version ${packagedVersion} != repository version ${expectedVersion}`);
  console.log(`[1/6] skill zip installed (${Math.round(zipBytes / 1e6)} MB, engine v${packagedVersion})`);

  // ----------------------------------------------------------------- doctor
  const doctor = bootstrap(zipCliDirectory, ["doctor"]);
  if (!doctor.data.ready) fail(`doctor reports the target project is not ready: ${JSON.stringify(doctor.data.checks)}`);
  console.log(`[2/6] doctor ready (${doctor.data.checks.filter((c) => c.required && c.ok).length} required checks ok)`);

  // ------------------------------------------------------------------- init
  // Exercise the shipped defaults on a display-less runner without patching config.
  bootstrap(zipCliDirectory, ["init"]);
  const configPath = join(options.projectRoot, ".collect-i18n", "config.json");
  if (!existsSync(configPath)) fail("init did not create .collect-i18n/config.json");
  const config = JSON.parse(readFileSync(configPath, "utf8"));
  if (config.browser.headless !== true) fail("init must enable headless capture");
  console.log(`[3/6] initialized (${config.locales.roots.join(", ")}, headless by default)`);

  // -------------------------------------------------------------------- run
  // Default background mode on purpose: the daemon spawn path is exactly
  // what in-repo tests never exercised and what v0.5.0 broke silently.
  const runResult = bootstrap(zipCliDirectory, [
    "run",
    "--output", outputWorkbook,
    "--deadline-minutes", options.deadline,
    "--deterministic-timeout-minutes", options.deterministic,
  ], { timeoutMs: (Number(options.deadline) + 4) * 60 * 1000 });
  const data = runResult.data;
  const counts = data.status?.counts ?? {};
  const blockedActions = new Set(["failed", "restart"]);
  if (!Number(counts.total)) fail(`run reported no tasks: ${JSON.stringify(counts)}`);
  if (!Number(counts.captured)) fail(`run captured nothing: ${JSON.stringify(counts)}`);
  if (Number(counts.failed) !== 0) fail(`run had failures: ${JSON.stringify(counts)}`);
  if (blockedActions.has(data.nextAction)) fail(`run nextAction is ${data.nextAction}`);
  if (!existsSync(data.workbook?.outputPath ?? "")) fail(`workbook missing: ${data.workbook?.outputPath}`);
  const artifacts = bootstrap(zipCliDirectory, ["artifacts", "--session", data.sessionId, "--verify"]).data;
  if (!artifacts.verification.ok || !artifacts.verification.verified) fail("missing or corrupt packaged evidence");
  const index = JSON.parse(readFileSync(artifacts.artifacts.manifest, "utf8"));
  if (index.tasks.length !== counts.total || index.exports[0]?.outputPath !== outputWorkbook ||
      index.tasks.some(task => task.screenshotPath && !task.screenshotPath.startsWith(artifacts.artifacts.evidenceDir))) {
    fail("session artifact index does not match the packaged collector");
  }
  const htmlPath = outputWorkbook.replace(/\.xlsx$/i, ".html");
  if (data.workbook.htmlPath !== htmlPath || !existsSync(htmlPath) || !statSync(htmlPath).size) {
    fail(`missing companion HTML: ${htmlPath}`);
  }
  console.log(`[4/6] run ok: total ${counts.total}, captured ${counts.captured}, pending ${counts.pending}, needs_agent ${counts.needs_agent}, needs_manual ${counts.needs_manual}, failed 0, nextAction ${data.nextAction}`);

  // ---------------------------------------------------------------- workbook
  const requireFromExcel = createRequire(pathToFileURL(join(repositoryRoot, "packages", "excel", "package.json")));
  const ExcelJS = requireFromExcel("exceljs");
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(data.workbook.outputPath);
  if (workbook.worksheets.length !== 1) fail(`workbook has ${workbook.worksheets.length} worksheets`);
  const sheet = workbook.worksheets[0];
  const header = sheet.getRow(1).values.slice(1);
  if (sheet.columnCount !== 3 || header.join("|") !== "中文|英文|Key Path") {
    fail(`workbook header drifted: ${header.join(" | ")}`);
  }
  const total = Number(counts.total);
  if (sheet.rowCount !== total + 1 || sheet.actualRowCount !== total + 1 || sheet.hasMerges) {
    fail(`expected one unmerged worksheet row per key (${total} keys)`);
  }
  const keys = new Set();
  for (let row = 2; row <= sheet.rowCount; row++) {
    const [chinese, english, keyPath] = sheet.getRow(row).values.slice(1);
    if (!keyPath || keys.has(keyPath) || chinese !== english) fail(`invalid translation row ${row}`);
    keys.add(keyPath);
  }
  if (data.workbook.imageCount !== 0 || workbook.model.media?.length || sheet.getImages().length) {
    fail("the translation workbook must not contain screenshots");
  }

  // Count the embedded screenshots in the delivered HTML without decoding
  // potentially hundreds of megabytes of image data to a UTF-16 string.
  const html = readFileSync(htmlPath);
  const prefix = Buffer.from('src="data:image/');
  let htmlImageCount = 0;
  for (let pos = html.indexOf(prefix); pos >= 0; pos = html.indexOf(prefix, pos + prefix.length)) {
    htmlImageCount++;
  }
  if (!htmlImageCount || htmlImageCount !== data.workbook.htmlImageCount || htmlImageCount !== data.workbook.stats?.captured) {
    fail(`HTML images ${htmlImageCount} != export htmlImageCount ${data.workbook.htmlImageCount} or stats.captured ${data.workbook.stats?.captured}`);
  }
  console.log(`[5/6] verified ${total} three-column translation rows without images, ${htmlImageCount} screenshots in HTML`);

  // -------------------------------------------------------------------- stop
  const stop = bootstrap(zipCliDirectory, ["stop"]);
  if (stop.data.stopped === false && !stop.data.alreadyStopped) fail(`stop did not shut the service down: ${JSON.stringify(stop.data)}`);
  console.log("[6/6] service stopped cleanly");

  // A different checkout, without a package.json, init, Vite, driver or package manager.
  const projectRoot = join(workspace, "import-only");
  const returns = join(workspace, "return.xlsx");
  const nodeArgs = process.allowedNodeEnvironmentFlags.has("--no-experimental-sqlite") ? ["--no-experimental-sqlite"] : [];
  const isolated = { projectRoot, nodeArgs, env: { ...process.env, PATH: "", NODE_PATH: "", npm_execpath: "",
    COLLECT_I18N_STATE_DIR: join(workspace, "import-state"), COLLECT_I18N_PLAYWRIGHT_MODULE: "unused" } };
  const source = join(projectRoot, "zh-cn");
  mkdirSync(source, { recursive: true });
  writeFileSync(join(source, "form.json"), JSON.stringify({ save: "保存 {name}" }));
  const translated = new ExcelJS.Workbook();
  const returned = translated.addWorksheet("Translations");
  returned.addRow(["中文", "英文", "Key Path"]);
  returned.addRow(["保存 {name}", "Save {name}", "form.save"]);
  await translated.xlsx.writeFile(returns);
  const importArgs = ["import", "--file", returns, "--summary"];
  const preview = bootstrap(zipCliDirectory, [...importArgs, "--dry-run"], isolated).data;
  if (!preview.canApply || preview.translatedRows !== 1 || !preview.previewId ||
      readdirSync(projectRoot).length !== 1 || !existsSync(preview.reportPath)) fail("standalone dry-run failed");
  const applied = bootstrap(zipCliDirectory, [...importArgs, "--apply", "--preview-id", preview.previewId], isolated).data;
  if (!applied.applied || applied.writtenFiles.length !== 1 ||
      JSON.parse(readFileSync(join(projectRoot, "en-us/form.json"), "utf8")).save !== "Save {name}") fail("standalone apply failed");
  if (readdirSync(join(workspace, "import-state"), { recursive: true }).some(file => file.endsWith(".sqlite"))) {
    fail("standalone import opened a collection database");
  }
  console.log("[packaged-smoke] offline standalone import and session artifact index verified");

  // ------------------------------------------------------- dsh tgz (engine)
  const tgzDir = join(workspace, "tgz");
  mkdirSync(tgzDir, { recursive: true });
  // --dir packs the PLUGIN manifest; a positional directory arg makes pnpm
  // pack the workspace root instead.
  run("pnpm", ["--dir", join(repositoryRoot, "plugins", "dsh-collect-i18n"), "pack", "--pack-destination", tgzDir]);
  const tgzName = readdirSync(tgzDir).find((name) => name.endsWith(".tgz"));
  if (!tgzName) fail("pnpm pack produced no tarball");
  if (!tgzName.includes(expectedVersion)) fail(`tarball ${tgzName} does not carry version ${expectedVersion}`);
  const extractedTgz = join(tgzDir, "package");
  // A relative archive name avoids GNU tar treating C:/ as a remote host,
  // without relying on --force-local (unsupported by Windows' BSD tar).
  run("tar", ["-xzf", tgzName, "-C", tgzDir], { cwd: tgzDir });
  const tgzVersion = JSON.parse(readFileSync(join(extractedTgz, "cli", "package.json"), "utf8")).version;
  if (tgzVersion !== expectedVersion) fail(`tarball engine version ${tgzVersion} != ${expectedVersion}`);
  verifyStudio(join(extractedTgz, "cli"));
  const repeated = bootstrap(join(extractedTgz, "cli"), [...importArgs, "--apply"], isolated).data;
  if (repeated.alreadyCurrentRows !== 1 || repeated.writtenFiles.length || repeated.backupFiles.length) fail("repeat import rewrote a target");
  const tgzDoctor = bootstrap(join(extractedTgz, "cli"), ["doctor"]);
  if (!tgzDoctor.data.ready) fail("doctor failed from the packed dsh plugin engine");
  console.log(`[packaged-smoke] dsh tarball ${tgzName}: engine v${tgzVersion}, doctor ready`);

  console.log(`[packaged-smoke] PASSED — packaged artifacts drive a real workflow end to end.`);
} catch (error) {
  fail(error instanceof Error ? error.stack ?? error.message : String(error));
} finally {
  // Always release the target project's service and remove the temp tree.
  try {
    const bootstrapPath = join(extractedZip, "collect-i18n", "cli", "bootstrap.mjs");
    if (existsSync(bootstrapPath)) {
      spawnSync(process.execPath, [bootstrapPath, "--project", options.projectRoot, "--json", "--non-interactive", "stop"], {
        cwd: options.projectRoot, encoding: "utf8", timeout: 60_000,
      });
    }
  } catch { /* best effort */ }
  rmSync(workspace, { recursive: true, force: true });
}
