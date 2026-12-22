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

// Each app has the same source catalog on disk and ignores navigator.language.
it.each([
  { scenario: "switches a single selected key and its page to zh_CN", catalog: "full" },
  { scenario: "sets an imported language cookie before the first hash-route render", catalog: "cookie" },
  { scenario: "applies an explicit project-specific preference before lazy loading the first locale pack", catalog: "planned" },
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
    const planned = catalog === "planned";
    const cookie = catalog === "cookie" || planned;
    const name = planned ? "uiRegion" : "x-ui-locale";
    const value = planned ? "CN_1" : "zh_CN";
    if (cookie) await writeFile(join(project, "src/constants.ts"), "export const UI_COOKIE = " + JSON.stringify(name));
    // Without the cookie at startup there is no Chinese pack for the
    // collector to switch to, even if it changes the Composer later.
    const initialLocale = cookie ? `
      import { UI_COOKIE as LANGUAGE_COOKIE } from './constants'
      function getCookie(name) {
        return document.cookie.split('; ').find(pair => pair.startsWith(name + '='))?.split('=')[1]
      }
      const locale = getCookie(LANGUAGE_COOKIE) === '${value}' ? 'zh-CN' : 'en-US'
      if (locale === 'zh-CN') messages[locale] = { form: (await import('./locales/zh-cn/form.json')).default }
    ` : `
      import form from './locales/zh-cn/form.json'
      const locale = 'en-US'
    `;
    await writeFile(join(project, "src/main.js"), `
      import { createApp, h } from 'vue'
      import { createI18n } from 'vue-i18n'
      import { createRouter, createWebHashHistory, RouterView } from 'vue-router'
      const router = createRouter({ history: createWebHashHistory(), routes: [
        { path: '/', component: { render: () => h('main', 'Home') } },
        { path: '/settings', component: () => import('./panel.js') }
      ] })
      const messages = { 'en-US': { form: { title: 'Settings', save: 'Save' } } }
      ${initialLocale}
      ${catalog === "full" ? "messages.zh_CN = { form }" : ""}
      ${catalog === "partial" ? "messages.zh_CN = { form: { title: form.title } }" : ""}
      createApp({ render: () => h(RouterView) })
        .use(createI18n({ legacy: false, locale, fallbackLocale: 'en-US', messages }))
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
    const preferenceFile = join(root, "preference.json");
    const args = planned ? ["--locale-file", preferenceFile] : [];
    if (planned) {
      expect((await run("doctor")).localePreflight.localeCookie).toBeUndefined();
      await writeFile(preferenceFile, JSON.stringify({ localeCookie: { name, value } }));
    }
    if (cookie) {
      const { localePreflight } = await run("doctor", ...args);
      expect(localePreflight.localeCookie).toBe(name);
      expect(JSON.stringify(localePreflight)).not.toContain(value);
    }
    const { configFile } = await run("init");
    const config = JSON.parse(await readFile(configFile, "utf8"));
    if (cookie) expect(config.browser.localeCookie).toEqual(planned ? undefined : { name, value });
    expect(config.browser.headless).toBe(true);
    // Exercise the previous init default together with a session override.
    if (planned) config.browser.headless = false;
    config.browser.sweep = { enabled: false };
    await writeFile(configFile, JSON.stringify(config));
    const click = catalog === "partial" ? ["--click", "#edit"] : [];
    const result = await run("run", "--foreground", "--key", "form.save", ...click, ...args);
    if (planned) expect(await readFile(configFile, "utf8")).toBe(JSON.stringify(config));
    if (catalog !== "full" && !cookie) {
      expect(result.status).toMatchObject({ counts: { total: 1, captured: 0 }, evidenceCount: 0 });
      expect(result.workbook).toMatchObject({ imageCount: 0, htmlImageCount: 0, stats: { captured: 0 } });
      expect(result.status.lastFailure.message).toContain("locale_mismatch");
      expect(result.status.localeMismatchCount).toBe(1);
      if (catalog === "partial") expect(result.interactions[0].error).toContain("locale_mismatch");
      return;
    }
    expect(result.workbook).toMatchObject({ rowCount: 1, imageCount: 0, htmlImageCount: 1, stats: { captured: 1 } });
    const projects = join(state, "projects");
    const db = new DatabaseSync(join(projects, (await readdir(projects))[0], "state.sqlite"), { readOnly: true });
    try {
      const row = db.prepare("SELECT data_json FROM evidence WHERE session_id=?").get(result.sessionId);
      const evidence = JSON.parse(String(row?.data_json));
      expect(evidence).toMatchObject({ key: "form.save", text: "保存" });
      const url = new URL(evidence.route);
      expect(url.searchParams.get("heading")).toMatch(/^设置/);
      if (cookie) {
        expect(url.hash).toBe("#/settings");
        expect([...url.searchParams.keys()]).toEqual(["heading"]);
      }
    } finally { db.close(); }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
