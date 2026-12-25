import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, it } from "vitest";

const execute = promisify(execFile);
const repo = fileURLToPath(new URL("../../../", import.meta.url));
const cli = join(repo, "plugins/dsh-collect-i18n/cli/bootstrap.mjs");
const runnerRequire = createRequire(join(repo, "packages/runner/package.json"));

it("captures a pending report overlay before it closes and the result after the mock completes", async () => {
  const root = await mkdtemp(join(tmpdir(), "collect-pending-"));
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
    const labels = { loading: "正在加载报表", ready: "报表加载完成" };
    await writeFile(join(project, "src/locales/zh-cn/report.json"), JSON.stringify(labels));
    await writeFile(join(project, "src/main.js"), `
      import { createApp, h, ref } from 'vue'
      import { createI18n, useI18n } from 'vue-i18n'
      import report from './locales/zh-cn/report.json'
      const app = createApp({ setup() {
        const { t } = useI18n()
        const loading = ref(false), ready = ref(false)
        async function load(event) {
          if (!event.isTrusted) return
          loading.value = true
          try {
            const data = await fetch('/api/report.json').then(response => response.json())
            ready.value = data.state === 'READY'
          } finally { loading.value = false }
        }
        return () => h('main', [
          h('button', { type: 'button', 'data-testid': 'load', onClick: load }, '查询报表'),
          loading.value && h('div', {
            class: 'el-loading-mask',
            style: 'position:fixed;inset:0;display:grid;place-items:center;background:#eff6ff'
          }, [h('p', { class: 'el-loading-text' }, t('report.loading'))]),
          !loading.value && ready.value && h('h2', t('report.ready'))
        ])
      } })
      app.use(createI18n({ legacy: false, locale: 'zh-CN', messages: { 'zh-CN': { report } } })).mount('#app')
    `);
    const { configFile } = await run("init");
    const config = JSON.parse(await readFile(configFile, "utf8"));
    expect(config.browser.headless).toBe(true);
    // Only the click in the plan should initiate the request.
    config.browser.sweep = { enabled: false };
    await writeFile(configFile, JSON.stringify(config));
    const planFile = join(root, "plans.json");
    const click = { type: "click", locator: { kind: "testId", value: "load" } };
    const report = { id: "report", method: "GET", url: "/api/report.json", delayMs: 4_000, body: { state: "READY" } };
    await writeFile(planFile, JSON.stringify([
      {
        version: 1, targetKey: "report.loading", route: "/",
        // A real loading overlay and an unrelated pending response cannot
        // satisfy the missing rule, even when both rules have a delay.
        mocks: [report, { ...report, id: "missing", url: "/api/other.json" }],
        steps: [
          click,
          { type: "waitForLocator", locator: { kind: "css", value: ".el-loading-mask" } },
          { type: "waitForMockPending", id: "missing", timeoutMs: 500 },
          { type: "capture" },
        ],
      },
      {
        version: 1, targetKey: "report.loading", route: "/", mocks: [report],
        steps: [
          click,
          { type: "waitForMockPending", id: "report" },
          { type: "waitForKey", key: "report.loading", timeoutMs: 5_000 },
          { type: "capture" },
          { type: "waitForMock", id: "report", timeoutMs: 10_000 },
          { type: "waitForKey", key: "report.ready", timeoutMs: 5_000 },
        ],
      },
    ]));
    const result = await run("run", "--foreground", "--key", "report.loading", "report.ready", "--plan-file", planFile);
    const mockHits = [{ id: "report", count: 1 }];
    expect(result.interactions).toMatchObject([
      {
        keyPath: "report.loading", status: "needs_agent", code: "mock_not_matched",
        details: {
          failedStep: { type: "waitForMockPending" },
          mockHits: expect.arrayContaining([{ id: "missing", count: 0 }]),
          requests: expect.arrayContaining([expect.objectContaining({ path: "/api/report.json", matched: "report" })]),
        },
      },
      { keyPath: "report.loading", status: "captured", mockHits },
    ]);
    expect(result.status.counts).toMatchObject({ total: 2, captured: 2 });
    expect(result.workbook).toMatchObject({ rowCount: 2, htmlImageCount: 2 });
    const projects = join(state, "projects");
    const db = new DatabaseSync(join(projects, (await readdir(projects))[0], "state.sqlite"), { readOnly: true });
    try {
      const rows = db.prepare("SELECT data_json FROM evidence WHERE session_id=? ORDER BY key_path").all(result.sessionId);
      const evidence = rows.map(row => JSON.parse(String(row.data_json)));
      expect(evidence).toMatchObject([
        { key: "report.loading", text: labels.loading, source: "agent", binding: "marker", mockHits },
        { key: "report.ready", text: labels.ready, source: "agent", binding: "marker", mockHits },
      ]);
      expect(evidence[0].screenshotSha256).not.toBe(evidence[1].screenshotSha256);
      const files = await readdir(dirname(evidence[0].screenshotPath));
      expect(files.filter(name => name.endsWith(".png"))).toHaveLength(2);
      const html = await readFile(result.workbook.htmlPath, "utf8");
      for (const item of evidence) {
        const png = await readFile(item.screenshotPath);
        expect(createHash("sha256").update(png).digest("hex")).toBe(item.screenshotSha256);
        expect(html).toContain(png.toString("base64"));
      }
    } finally { db.close(); }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
