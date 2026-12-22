import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, it } from "vitest";

const execute = promisify(execFile);
const repo = fileURLToPath(new URL("../../../", import.meta.url));
const runnerRequire = createRequire(join(repo, "packages/runner/package.json"));

function pngHash(src: string) {
  expect(src.startsWith("data:image/png;base64,")).toBe(true);
  return createHash("sha256").update(Buffer.from(src.split(",")[1], "base64")).digest("hex");
}

// Exercise the browser's actual rich-text clipboard across two tabs. Compare
// the pasted PNGs with the capture hashes, independently of the HTML exporter.
async function checkHtmlExport(runPath: string, exportPath: string, expected: string[][]) {
  const { chromium } = runnerRequire("playwright-core");
  const browser = await chromium.launch(existsSync("/usr/bin/chromium")
    ? { executablePath: "/usr/bin/chromium" } : { channel: "chrome" });
  try {
    const context = await browser.newContext({ viewport: { width: 1500, height: 1200 } });
    context.setDefaultTimeout(5000);
    const source = await context.newPage();
    const target = await context.newPage();
    await target.setContent('<main contenteditable="true"></main>');
    await source.bringToFront();
    await source.setContent(await readFile(runPath, "utf8"));

    const paste = async (selection: string[][]) => {
      await target.bringToFront();
      await target.evaluate(() => document.querySelector("main")!.replaceChildren());
      await target.locator("main").focus();
      await target.keyboard.press("Control+v");
      await target.waitForFunction(() => document.querySelector("main tr") &&
        Array.from(document.images).every(img => img.complete && img.naturalWidth === 1440 && img.naturalHeight === 900));
      const rows: string[][] = await target.evaluate(() =>
        Array.from(document.querySelectorAll<HTMLTableRowElement>("main tr"), tr =>
          Array.from(tr.cells, cell => cell.querySelector("img")?.src ?? cell.innerText)));
      expect(rows.map(row => row.map(value => value.startsWith("data:") ? pngHash(value) : value))).toEqual(selection);
      await source.bringToFront();
    };

    await source.locator("#shotCopy").click();
    await paste(expected.map(row => [row[2]]));

    await source.goto("about:blank");
    await source.setContent(await readFile(exportPath, "utf8"));
    const shot = source.locator("#sheet .shot").first();
    await shot.click();
    expect(await source.locator("#lightbox").isVisible()).toBe(false);
    await source.locator('#sheet [data-r="4"][data-c="0"]').click({ modifiers: ["Shift"] });
    await source.keyboard.press("Control+c");
    await paste(expected.slice(0, 4).map(row => row.slice(0, 3)));

    await shot.dblclick();
    expect(await source.locator("#lightbox").isVisible()).toBe(true);
    expect(pngHash(await source.locator("#raw").getAttribute("src"))).toBe(expected[0][2]);
    await source.locator("#scale").click();
    expect(await source.locator("#raw").boundingBox()).toMatchObject({ width: 1440, height: 900 });
    await source.keyboard.press("Escape");
    await source.keyboard.press("Control+a");
    await source.locator("#copy").click();
    await paste([["中文", "英文", "截图", "Key Path"], ...expected]);
  } finally {
    await browser.close();
  }
}

// Exercise the shipped entry including Commander, the service and SQLite.
// CI verifies that the committed DSH bundle matches the source build.
it("captures 34 dialog-only keys after hover + click in a JS hash SPA and re-exports the same scope", async () => {
  const root = await mkdtemp(join(tmpdir(), "collect-dialog-"));
  const project = join(root, "app");
  const keys = Array.from({ length: 34 }, (_, i) => "form.k" + i);
  const cli = join(repo, "plugins/dsh-collect-i18n/cli/bootstrap.mjs");
  const driver = process.env.COLLECT_I18N_PLAYWRIGHT_MODULE || runnerRequire.resolve("playwright-core");
  const run = async (...args: string[]) => {
    const { stdout } = await execute(process.execPath, [cli, "--json", "--project", project, ...args], {
      timeout: 50_000, env: {
        ...process.env, COLLECT_I18N_PLAYWRIGHT_MODULE: driver, COLLECT_I18N_SKIP_DRIVER_INSTALL: "1",
        COLLECT_I18N_STATE_DIR: join(root, "state"), COLLECT_I18N_REUSE_SERVER: "0",
      },
    });
    return JSON.parse(stdout).data;
  };
  try {
    await mkdir(join(project, "src/locales/zh-cn"), { recursive: true });
    await symlink(join(repo, "examples/vue-i18n-translation-lab/node_modules"), join(project, "node_modules"), "junction");
    await writeFile(join(project, "package.json"), JSON.stringify({
      type: "module", dependencies: { vite: "*", vue: "*", "vue-i18n": "*", "vue-router": "*" },
    }));
    await writeFile(join(project, "vite.config.js"), 'export default { base: "/demo/" }');
    await writeFile(join(project, "index.html"), '<div id="app"></div><script type="module" src="/src/main.js"></script>');
    await writeFile(join(project, "src/locales/zh-cn/form.json"), JSON.stringify({
      ...Object.fromEntries(keys.map((_, i) => ["k" + i, "字段" + i])), extra: "未选中",
    }));
    await writeFile(join(project, "src/main.js"), `
      import { createApp, h } from 'vue'
      import { createI18n } from 'vue-i18n'
      import { createRouter, createWebHashHistory, RouterView } from 'vue-router'
      import form from './locales/zh-cn/form.json'
      const router = createRouter({ history: createWebHashHistory(), routes: [
        { path: '/', component: { render: () => h('main', 'Home') } },
        { path: '/models', component: () => import('./panel.js') }
      ] })
      createApp({ render: () => h(RouterView) })
        .use(createI18n({ legacy: false, locale: 'zh-CN', messages: { 'zh-CN': { form } } }))
        .use(router).mount('#app')
    `);
    await writeFile(join(project, "src/panel.js"), `
      import { h, ref } from 'vue'
      import { useI18n } from 'vue-i18n'
      export default { setup() {
        const { t } = useI18n(), menu = ref(false), open = ref(false)
        return () => h('main', [
          h('div', { id: 'menu', onMouseenter: () => menu.value = true }, [
            'Menu', menu.value && h('button', { id: 'create', onClick: () => open.value = true }, 'Create')
          ]),
          open.value && h('dialog', { open: true, style: 'display:grid;grid-template-columns:repeat(5,140px);gap:15px' },
            ${JSON.stringify(keys)}.map(key => h('span', t(key))))
        ])
      } }
    `);
    const init = await run("init");
    expect(init.routerMode).toBe("hash");
    expect(init.discoveredRoutes).toContain("/models");
    const config = JSON.parse(await readFile(init.configFile, "utf8"));
    expect(config.browser.headless).toBe(true);
    config.browser.viewport = { width: 1440, height: 900 };
    config.browser.sweep = { enabled: false };
    await writeFile(init.configFile, JSON.stringify(config));
    const result = await run("run", "--foreground", "--key", ...keys, "--hover", "#menu", "--click", "#create");
    expect(result.interactions).toEqual([{ keyPath: keys[0], status: "captured" }]);
    expect(result.status).toMatchObject({ status: "stopped", counts: { captured: 34, total: 34 } });
    expect(result.workbook).toMatchObject({ rowCount: 34, imageCount: 0, htmlImageCount: 34, stats: { captured: 34 } });
    expect(result.workbook.htmlPath).toBe(result.workbook.outputPath.replace(/\.xlsx$/i, ".html"));
    const again = await run("export", "--session", result.sessionId, "--output", join(root, "again.xlsx"));
    expect(again).toMatchObject({ scope: "session", rowCount: 34, imageCount: 0, htmlImageCount: 34, stats: { captured: 34 }, htmlPath: join(root, "again.html") });
    const projects = join(root, "state", "projects");
    const db = new DatabaseSync(join(projects, (await readdir(projects))[0], "state.sqlite"), { readOnly: true });
    const hashes = new Map<string, string>();
    try {
      const evidence = db.prepare("SELECT key_path, screenshot_sha256 FROM evidence WHERE session_id=?").all(result.sessionId);
      for (const row of evidence) hashes.set(String(row.key_path), String(row.screenshot_sha256));
    } finally {
      db.close();
    }
    expect(hashes.size).toBe(keys.length);
    await checkHtmlExport(result.workbook.htmlPath, again.htmlPath, keys.toSorted().map(key => {
      const text = key.replace("form.k", "字段");
      return [text, text, hashes.get(key)!, key];
    }));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
