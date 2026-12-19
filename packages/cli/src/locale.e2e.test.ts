import { execFile } from "node:child_process";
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
const cli = join(repo, "plugins/dsh-collect-i18n/cli/bootstrap.mjs");
const runnerRequire = createRequire(join(repo, "packages/runner/package.json"));

// The same source catalog is on disk for all three cases. The app ignores
// navigator.language and loads all, none, or part of the Chinese catalog.
it.each([
  { scenario: "switches a single selected key and its page to zh_CN", catalog: "full" },
  { scenario: "rejects English evidence when Chinese messages are unavailable", catalog: "missing" },
  { scenario: "rejects an English fallback after a click even with a Chinese Composer", catalog: "partial" },
])("$scenario", async ({ catalog }) => {
  const root = await mkdtemp(join(tmpdir(), "collect-locale-"));
  const project = join(root, "app");
  const state = join(root, "state");
  const run = async (...args: string[]) => {
    const { stdout } = await execute(process.execPath, [cli, "--json", "--project", project, ...args], {
      timeout: 50_000,
      env: {
        ...process.env,
        COLLECT_I18N_PLAYWRIGHT_MODULE: process.env.COLLECT_I18N_PLAYWRIGHT_MODULE || runnerRequire.resolve("playwright-core"),
        COLLECT_I18N_SKIP_DRIVER_INSTALL: "1", COLLECT_I18N_STATE_DIR: state, COLLECT_I18N_REUSE_SERVER: "0",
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
    await writeFile(join(project, "vite.config.js"), "export default {}");
    await writeFile(join(project, "index.html"), '<div id="app"></div><script type="module" src="/src/main.js"></script>');
    await writeFile(join(project, "src/locales/zh-cn/form.json"), JSON.stringify({ title: "设置", save: "保存" }));
    await writeFile(join(project, "src/main.js"), `
      import { createApp, h } from 'vue'
      import { createI18n } from 'vue-i18n'
      import { createRouter, createWebHashHistory, RouterView } from 'vue-router'
      import form from './locales/zh-cn/form.json'
      const router = createRouter({ history: createWebHashHistory(), routes: [
        { path: '/', component: { render: () => h('main', 'Home') } },
        { path: '/settings', component: () => import('./panel.js') }
      ] })
      const messages = { 'en-US': { form: { title: 'Settings', save: 'Save' } } }
      ${catalog === "full" ? "messages.zh_CN = { form }" : ""}
      ${catalog === "partial" ? "messages.zh_CN = { form: { title: form.title } }" : ""}
      createApp({ render: () => h(RouterView) })
        .use(createI18n({ legacy: false, locale: 'en-US', fallbackLocale: 'en-US', messages }))
        .use(router).mount('#app')
    `);
    // The evidence URL records the unselected heading's actual DOM text,
    // independently of the text the collector reads from the selected button.
    await writeFile(join(project, "src/panel.js"), `
      import { h, onMounted, onUpdated, ref } from 'vue'
      import { useI18n } from 'vue-i18n'
      export default { setup() {
        const { t } = useI18n()
        const editing = ref(${catalog !== "partial"})
        const recordHeading = () => {
          const url = new URL(location.href)
          url.searchParams.set('heading', document.querySelector('h1').innerText)
          history.replaceState(history.state, '', url)
        }
        onMounted(recordHeading)
        onUpdated(recordHeading)
        return () => h('main', [
          h('h1', t('form.title')),
          h('button', { id: 'edit', onClick: () => editing.value = true }, '✎'),
          editing.value && h('button', t('form.save'))
        ])
      } }
    `);
    const { configFile } = await run("init");
    const config = JSON.parse(await readFile(configFile, "utf8"));
    config.browser.headless = true;
    config.browser.sweep = { enabled: false };
    await writeFile(configFile, JSON.stringify(config));
    const click = catalog === "partial" ? ["--click", "#edit"] : [];
    const result = await run("run", "--foreground", "--key", "form.save", ...click);
    if (catalog !== "full") {
      expect(result.status).toMatchObject({ counts: { total: 1, captured: 0 }, evidenceCount: 0 });
      expect(result.workbook.imageCount).toBe(0);
      expect(result.status.lastFailure.message).toContain("locale_mismatch");
      if (catalog === "partial") expect(result.interactions[0].error).toContain("locale_mismatch");
      return;
    }
    expect(result.workbook).toMatchObject({ rowCount: 1, imageCount: 1 });
    const projects = join(state, "projects");
    const db = new DatabaseSync(join(projects, (await readdir(projects))[0], "state.sqlite"), { readOnly: true });
    try {
      const row = db.prepare("SELECT data_json FROM evidence WHERE session_id=?").get(result.sessionId);
      const evidence = JSON.parse(String(row?.data_json));
      expect(evidence).toMatchObject({ key: "form.save", text: "保存" });
      expect(new URL(evidence.route).searchParams.get("heading")).toMatch(/^设置/);
    } finally { db.close(); }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
