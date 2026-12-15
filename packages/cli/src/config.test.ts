import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ProjectConfigSchema } from "@collect-i18n/core";
import { configPath, createDefaultConfig, findAvailablePort, loadConfig, saveConfig } from "./config.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function project(source: string, entry = "i18n.ts"): Promise<string> {
  const root = join(tmpdir(), `collect-i18n-config-${randomUUID()}`);
  roots.push(root);
  await mkdir(join(root, "src"), { recursive: true });
  await writeFile(join(root, "package.json"), JSON.stringify({ scripts: { dev: "vite" } }), "utf8");
  await writeFile(join(root, "src", entry), source, "utf8");
  return root;
}

describe("worktree configuration", () => {
  it("uses the selected checkout for project paths without rewriting a copied config", async () => {
    const root = await project("");
    const original = `${root}-main`;
    const saved = JSON.stringify({
      projectRoot: original,
      app: { workingDirectory: original, viteMode: "mock" },
      i18n: { module: join(original, "src", "i18n.ts"), exportName: "appI18n" },
    });
    await mkdir(join(root, ".collect-i18n"));
    await writeFile(configPath(root), saved);
    await expect(loadConfig(root)).resolves.toMatchObject({
      projectRoot: root,
      app: { workingDirectory: root, viteMode: "mock" },
      i18n: { module: join(root, "src", "i18n.ts"), exportName: "appI18n" },
    });
    expect(await readFile(configPath(root), "utf8")).toBe(saved);
  });

  it("keeps custom working directories and relative or external modules", async () => {
    const root = await project("");
    const original = `${root}-main`;
    const workingDirectory = join(original, "app");
    await mkdir(join(root, ".collect-i18n"));
    for (const module of ["src/i18n.ts", join(`${original}-shared`, "i18n.ts")]) {
      await writeFile(configPath(root), JSON.stringify({
        projectRoot: original, app: { workingDirectory }, i18n: { module },
      }));
      await expect(loadConfig(root)).resolves.toMatchObject({
        projectRoot: root, app: { workingDirectory }, i18n: { module },
      });
    }
  });
});

describe("default project configuration", () => {
  it("does not advertise a dev command that the service never executes", async () => {
    const root = await project("");
    expect((await createDefaultConfig(root)).app).not.toHaveProperty("devCommand");
    expect(ProjectConfigSchema.parse({ projectRoot: root, app: { devCommand: "pnpm dev" } }).app.devCommand).toBe("pnpm dev");
  });

  it("initializes JavaScript projects without assuming a TypeScript module or named export", async () => {
    const root = await project("import { createI18n } from 'vue-i18n'; export default createI18n({})", "main.js");
    await saveConfig(await createDefaultConfig(root));
    expect(JSON.parse(await readFile(configPath(root), "utf8")).i18n.module).toBe("auto");
    expect((await loadConfig(root)).i18n).toEqual({ module: "auto", exportName: "i18n" });
  });

  it("moves to the next port when the preferred Vite port belongs to another app", async () => {
    const occupied = createServer();
    await new Promise<void>((resolveListen, reject) => {
      occupied.once("error", reject);
      occupied.listen({ host: "127.0.0.1", port: 0 }, () => resolveListen());
    });
    const address = occupied.address();
    if (!address || typeof address === "string") throw new Error("missing fixture port");
    try {
      await expect(findAvailablePort(address.port, 2)).resolves.toBe(address.port + 1);
    } finally {
      await new Promise<void>((resolveClose) => occupied.close(() => resolveClose()));
    }
  });

  it("detects a source-declared Chinese locale cookie", async () => {
    const root = await project(`
      export const LOCALE_COOKIE = 'x-gde-locale'
      export const locale = readCookie(LOCALE_COOKIE) === 'zh_CN' ? 'zh-CN' : 'en-US'
    `);
    await expect(createDefaultConfig(root)).resolves.toMatchObject({
      browser: {
        cookies: [{ name: "x-gde-locale", value: "zh_CN" }],
        localeCookie: { name: "x-gde-locale", value: "zh_CN" },
      },
    });
  });

  it("does not invent a locale cookie when the project does not declare one", async () => {
    const root = await project("export const locale = 'zh-CN'");
    await expect(createDefaultConfig(root)).resolves.toMatchObject({
      browser: { cookies: [], localeCookie: undefined },
    });
  });

  it("accepts backward-compatible custom loading selectors in the browser config", async () => {
    const root = await project("export const locale = 'zh-CN'");
    const config = await createDefaultConfig(root);
    expect(config.browser.loadingSelectors).toBeUndefined();
    const parsed = ProjectConfigSchema.parse({
      ...config,
      browser: { ...config.browser, loadingSelectors: [".custom-spinner"] },
    });
    expect(parsed.browser.loadingSelectors).toEqual([".custom-spinner"]);
  });
});
