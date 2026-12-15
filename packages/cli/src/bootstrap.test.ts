import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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

  it.skipIf(process.platform === "win32")("finds pnpm on PATH when bundled Node has no npm and npm_execpath is vp", () => {
    const bin = join(root, "bin");
    mkdirSync(bin);
    const node = join(bin, "node");
    symlinkSync(process.execPath, node);
    writeFileSync(join(bin, "vp.js"), "process.exit(3);");
    writeFileSync(join(bin, "pnpm"), `#!/usr/bin/env node
      const fs = require('node:fs');
      if (!process.argv.includes('--ignore-workspace')) process.exit(4);
      fs.mkdirSync('node_modules/playwright-core', {recursive:true});
      fs.writeFileSync('node_modules/playwright-core/package.json','{"name":"playwright-core","version":"1.55.0"}');
      fs.writeFileSync('node_modules/playwright-core/index.mjs',"export const chromium = 'available';");
    `, { mode: 0o755 });
    // Node normally dereferences its executable path, so point the bootstrap
    // at a temporary bin directory without copying the runtime.
    const result = spawnSync(process.execPath, [
      "--input-type=module", "--eval",
      `process.execPath = ${JSON.stringify(node)}; await import(${JSON.stringify(pathToFileURL(bootstrap).href)});`,
      bootstrap, "run", "--project", project,
    ], {
      cwd: root, encoding: "utf8",
      env: { PATH: bin, npm_execpath: join(bin, "vp.js"), COLLECT_I18N_CACHE: cache },
    });
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout).driver).toBe(pathToFileURL(join(cache, "1.2.3/node_modules/playwright-core/index.mjs")).href);
  });

  it.each(["npm-cli.js", "pnpm.cjs"])("runs %s only in the versioned cache and keeps stdout clean", name => {
    const installer = join(root, name);
    writeFileSync(installer, `
      const fs = require("node:fs");
      fs.writeFileSync("args.json", JSON.stringify(process.argv.slice(2)));
      fs.mkdirSync("node_modules/playwright-core", {recursive:true});
      fs.writeFileSync("node_modules/playwright-core/package.json", '{"name":"playwright-core","version":"1.56.1"}');
      fs.writeFileSync("node_modules/playwright-core/index.mjs", "export const chromium = 'available';");
      console.log("setup output");
    `);
    const env = { COLLECT_I18N_SKIP_DRIVER_INSTALL: "0", npm_execpath: installer };
    const result = run(["--project", project, "run"], env);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain("setup output");
    const dir = join(cache, "1.2.3");
    expect(JSON.parse(result.stdout).driver).toBe(pathToFileURL(join(dir, "node_modules/playwright-core/index.mjs")).href);
    const args = JSON.parse(readFileSync(join(dir, "args.json"), "utf8"));
    expect(args).toEqual(expect.arrayContaining(["install", "--ignore-scripts", dir, name === "pnpm.cjs" ? "--ignore-workspace" : "--prefix"]));
    expect(existsSync(join(project, "node_modules"))).toBe(false);
    const linkedCache = join(root, "linked-cache");
    symlinkSync(project, linkedCache, "junction");
    const unsafe = run(["--project", project, "run"], { ...env, COLLECT_I18N_CACHE: linkedCache });
    expect(unsafe.status).toBe(1);
    expect(unsafe.stderr).toContain("outside the project");
    expect(existsSync(join(project, "1.2.3"))).toBe(false);
    const cacheWithLinkedModules = join(root, "cache-with-linked-modules");
    mkdirSync(join(cacheWithLinkedModules, "1.2.3"), { recursive: true });
    symlinkSync(project, join(cacheWithLinkedModules, "1.2.3", "node_modules"), "junction");
    const linked = run(["--project", project, "run"], { ...env, COLLECT_I18N_CACHE: cacheWithLinkedModules });
    expect(linked.status).toBe(1);
    expect(linked.stderr).toContain("linked driver cache");
    expect(existsSync(join(project, "playwright-core"))).toBe(false);
  });
});
