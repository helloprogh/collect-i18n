import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, it } from "vitest";

const execute = promisify(execFile);
const repo = fileURLToPath(new URL("../../../", import.meta.url));

// Exercise the shipped entry including Commander, the service and SQLite.
// CI verifies that the committed DSH bundle matches the source build.
it("captures 34 dialog-only keys after hover + click in a JS hash SPA and re-exports the same scope", async () => {
  const root = await mkdtemp(join(tmpdir(), "collect-dialog-"));
  const project = join(root, "app");
  const keys = Array.from({ length: 34 }, (_, i) => "form.k" + i);
  const cli = join(repo, "plugins/dsh-collect-i18n/cli/bootstrap.mjs");
  const driver = process.env.COLLECT_I18N_PLAYWRIGHT_MODULE ||
    createRequire(join(repo, "packages/runner/package.json")).resolve("playwright-core");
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
    config.browser.headless = true;
    config.browser.sweep = { enabled: false };
    await writeFile(init.configFile, JSON.stringify(config));
    const result = await run("run", "--foreground", "--key", ...keys, "--hover", "#menu", "--click", "#create");
    expect(result.interactions).toEqual([{ keyPath: keys[0], status: "captured" }]);
    expect(result.status).toMatchObject({ status: "stopped", counts: { captured: 34, total: 34 } });
    expect(result.workbook).toMatchObject({ rowCount: 34, imageCount: 34 });
    expect(await run("export", "--session", result.sessionId, "--output", join(root, "again.xlsx")))
      .toMatchObject({ scope: "session", rowCount: 34, imageCount: 34 });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
