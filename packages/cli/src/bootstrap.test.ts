import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

describe("packaged skill browser driver bootstrap", () => {
  let root: string;
  let bootstrap: string;
  let project: string;
  let cache: string;
  const driver = (dir: string, version = "1.55.1") => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "playwright-core", version }));
    const file = join(dir, "index.mjs");
    writeFileSync(file, "export const chromium = 'available';");
    return file;
  };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "collect driver-"));
    project = join(root, "project");
    cache = join(root, "cache");
    bootstrap = join(root, "skill/cli/bootstrap.mjs");
    mkdirSync(project);
    mkdirSync(dirname(bootstrap), { recursive: true });
    copyFileSync(new URL("../../../skill/collect-i18n/cli/bootstrap.mjs", import.meta.url), bootstrap);
    writeFileSync(join(dirname(bootstrap), "package.json"), JSON.stringify({
      type: "module", version: "1.2.3", dependencies: { "playwright-core": "^1.55.0" },
    }));
    writeFileSync(join(dirname(bootstrap), "bin.js"), `
      const driver = process.env.COLLECT_I18N_PLAYWRIGHT_MODULE;
      if (driver && !(await import(driver)).chromium) process.exit(2);
      console.log(JSON.stringify({ driver, args: process.argv.slice(2) }));
    `);
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  function run(args: string[], env: Record<string, string> = {}) {
    return spawnSync(process.execPath, [bootstrap, ...args], {
      cwd: root,
      encoding: "utf8",
      env: {
        ...process.env, NODE_PATH: "", COLLECT_I18N_CACHE: cache,
        COLLECT_I18N_SKIP_DRIVER_INSTALL: "1", COLLECT_I18N_PLAYWRIGHT_MODULE: "", ...env,
      },
    });
  }

  it("runs a source checkout from its matching checked-in distribution with no package manager or build", () => {
    const original = dirname(bootstrap);
    bootstrap = join(root, "skill/collect-i18n/cli/bootstrap.mjs");
    const bundled = join(root, "plugins/dsh-collect-i18n/cli");
    mkdirSync(dirname(bootstrap), { recursive: true });
    mkdirSync(bundled, { recursive: true });
    copyFileSync(join(original, "bootstrap.mjs"), bootstrap);
    copyFileSync(join(original, "bin.js"), join(bundled, "bin.js"));
    const expected = driver(join(bundled, "driver"));
    writeFileSync(join(bundled, "package.json"), JSON.stringify({
      name: "@collect-i18n/skill-cli", type: "module", version: "1.2.3", bundledDriver: { version: "1.55.1" },
    }));
    const invoke = () => run(["--project", project, "run"], { PATH: "" });
    expect(invoke().status).toBe(1);
    writeFileSync(join(root, "pnpm-workspace.yaml"), "packages: []");
    writeFileSync(join(root, "package.json"), '{"name":"collect-i18n","version":"0.0.0"}');
    expect(invoke().status).toBe(1);
    writeFileSync(join(root, "package.json"), '{"name":"collect-i18n","version":"1.2.3"}');
    expect(JSON.parse(invoke().stdout).driver).toBe(pathToFileURL(expected).href);
    expect(existsSync(cache)).toBe(false);
  });

  it("does not bootstrap a browser for help, or command names used as arguments", () => {
    for (const args of [["run", "--help"], ["--project", "start", "doctor"], ["export", "--key", "run"]]) {
      expect(run(args).status).toBe(0);
    }
    expect(existsSync(cache)).toBe(false);
  });

  it("honors explicit paths and file URLs ahead of the project, including spaces and #", () => {
    driver(join(project, "node_modules/playwright-core"));
    const file = driver(join(root, "local #driver"));
    const args = ["--project", project, "run"];
    const fromFlag = run([...args, "--playwright-module", dirname(file), "--skip-driver-install"]);
    const fromEnv = run(args, { COLLECT_I18N_PLAYWRIGHT_MODULE: pathToFileURL(file).href });
    for (const result of [fromFlag, fromEnv]) {
      expect(result.status, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({ driver: pathToFileURL(file).href, args });
    }
    expect(existsSync(cache)).toBe(false);
  });

  it("uses an already installed project driver, including pnpm nested dependencies", () => {
    const direct = driver(join(project, "node_modules/playwright-core"));
    const cached = driver(join(cache, "1.2.3/node_modules/playwright-core"));
    const args = ["start", "--project=" + project];
    expect(JSON.parse(run(args).stdout).driver).toBe(pathToFileURL(direct).href);
    driver(dirname(direct), "1.54.0");
    expect(JSON.parse(run(args).stdout).driver).toBe(pathToFileURL(cached).href);
    const playwright = join(project, "node_modules/playwright");
    const nested = driver(join(playwright, "node_modules/playwright-core"));
    writeFileSync(join(playwright, "package.json"), '{"name":"playwright"}');
    expect(JSON.parse(run(args).stdout).driver).toBe(pathToFileURL(nested).href);
  });

  it("does not install on invalid explicit paths, missing or incompatible drivers in offline mode", () => {
    driver(join(project, "node_modules/playwright-core"), "2.0.0");
    for (const path of ["./missing.js", "data:text/javascript,export default 1", "https://example.com/module.js"]) {
      const failed = run(["run", "--playwright-module", path]);
      expect(failed.status).toBe(1);
      expect(failed.stderr).toContain("absolute local driver path");
    }
    for (const failed of [
      run(["--project", project, "run"]),
      run(["serve", "--skip-driver-install"], { COLLECT_I18N_SKIP_DRIVER_INSTALL: "0" }),
    ]) {
      expect(failed.status).toBe(1);
      expect(failed.stderr).toContain("Automatic driver installation disabled");
      expect(failed.stderr).toContain("COLLECT_I18N_PLAYWRIGHT_MODULE");
    }
    expect(existsSync(cache)).toBe(false);
  });

  it("always uses the shipped driver offline, including background restart, without running a package manager", () => {
    const dir = dirname(bootstrap);
    const bundled = driver(join(dir, "driver"), "1.61.1");
    writeFileSync(join(dir, "package.json"), JSON.stringify({
      type: "module", version: "1.2.3", bundledDriver: { name: "playwright-core", version: "1.61.1" },
    }));
    driver(join(project, "node_modules/playwright-core"), "1.70.0");
    const env = { PATH: "", npm_execpath: join(root, "npm-cli.js"), COLLECT_I18N_SKIP_DRIVER_INSTALL: "" };
    writeFileSync(env.npm_execpath, 'require("node:fs").writeFileSync(' + JSON.stringify(join(root, "installed")) + ', "bad")');
    for (const command of [["run"], ["start"], ["serve"], ["manual", "capture"], ["agent", "execute"]]) {
      const result = run(["--project", project, ...command], env);
      expect(result.status, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout).driver).toBe(pathToFileURL(bundled).href);
    }
    driver(join(dir, "driver"), "1.50.0");
    expect(run(["run"], env).stderr).toContain("Extract the complete Skill");
    rmSync(bundled);
    for (const command of ["import", "export", "status", "scan"]) {
      expect(run([command], env).status).toBe(0);
    }
    expect(existsSync(cache)).toBe(false);
    expect(existsSync(join(root, "installed"))).toBe(false);
  });
});
