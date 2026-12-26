import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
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

it("captures trusted paste, clipboard import and hash-route startup reads through run --plan-file", async () => {
  const root = await mkdtemp(join(tmpdir(), "collect-clipboard-"));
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
    const labels = { pasted: "已粘贴示例节点", imported: "已从剪贴板导入图层", startup: "启动时已导入图层" };
    await writeFile(join(project, "src/locales/zh-cn/board.json"), JSON.stringify(labels));
    await writeFile(join(project, "src/main.js"), `
      import { createApp, h, ref } from 'vue'
      import { createI18n, useI18n } from 'vue-i18n'
      import board from './locales/zh-cn/board.json'
      const app = createApp({ setup() {
        const { t } = useI18n()
        const status = ref('')
        let copied = false
        if (location.hash === '#/start') {
          navigator.clipboard.readText().then(value => {
            if (value === '来自启动页') status.value = 'board.startup'
          })
        }
        function paste(event) {
          // fill() and a hand-dispatched ClipboardEvent must not qualify.
          if (copied && event.isTrusted && event.clipboardData.getData('text/plain') === '示例节点-42') {
            status.value = 'board.pasted'
          }
        }
        async function importLayer() {
          if (await navigator.clipboard.readText() === '示例图层-17') status.value = 'board.imported'
        }
        return () => h('main', [
          h('input', { 'data-testid': 'source', value: '示例节点-42', onCopy: e => { copied = e.isTrusted } }),
          h('textarea', { 'data-testid': 'target', onPaste: paste }),
          h('button', { 'data-testid': 'import', onClick: importLayer }, '导入图层'),
          status.value && h('p', t(status.value))
        ])
      } })
      app.use(createI18n({ legacy: false, locale: 'zh-CN', messages: { 'zh-CN': { board } } })).mount('#app')
    `);
    const { configFile } = await run("init");
    const config = JSON.parse(await readFile(configFile, "utf8"));
    expect(config.browser.headless).toBe(true);
    config.browser.sweep = { enabled: false };
    await writeFile(configFile, JSON.stringify(config));
    const planFile = join(root, "plans.json");
    const locator = (value: string) => ({ kind: "testId", value });
    await writeFile(planFile, JSON.stringify([
      {
        version: 1, targetKey: "board.pasted", route: "/",
        steps: [
          { type: "copy", locator: locator("source") },
          { type: "waitForClipboard", text: "示例节点-42", timeoutMs: 2_000 },
          { type: "paste", locator: locator("target") },
          { type: "waitForKey", key: "board.pasted", timeoutMs: 2_000 },
          { type: "capture" },
        ],
      },
      {
        version: 1, targetKey: "board.imported", route: "/",
        steps: [
          { type: "setClipboard", text: "示例图层-17" },
          { type: "click", locator: locator("import") },
          { type: "waitForKey", key: "board.imported", timeoutMs: 2_000 },
        ],
      },
      {
        version: 1, targetKey: "board.startup",
        steps: [
          { type: "setClipboard", text: "来自启动页" },
          { type: "goto", path: "/#/start" },
          { type: "waitForKey", key: "board.startup", timeoutMs: 2_000 },
        ],
      },
    ]));
    const result = await run("run", "--foreground", "--key", "board.pasted", "board.imported", "board.startup", "--plan-file", planFile);
    expect(result.interactions).toMatchObject([
      { keyPath: "board.pasted", status: "captured" },
      { keyPath: "board.imported", status: "captured" },
      { keyPath: "board.startup", status: "captured" },
    ]);
    expect(result.status.counts).toMatchObject({ total: 3, captured: 3 });
    expect(result.workbook).toMatchObject({ rowCount: 3, htmlImageCount: 3 });
    const html = await readFile(result.workbook.htmlPath, "utf8");
    const projects = join(state, "projects");
    const db = new DatabaseSync(join(projects, (await readdir(projects))[0], "state.sqlite"), { readOnly: true });
    try {
      const rows = db.prepare("SELECT data_json FROM evidence WHERE session_id=? ORDER BY key_path").all(result.sessionId);
      const evidence = rows.map(row => JSON.parse(String(row.data_json)));
      expect(evidence).toMatchObject([
        { key: "board.imported", text: labels.imported, source: "agent", binding: "marker" },
        { key: "board.pasted", text: labels.pasted, source: "agent", binding: "marker" },
        { key: "board.startup", text: labels.startup, source: "agent", binding: "marker" },
      ]);
      expect(new Set(evidence.map(item => item.screenshotSha256)).size).toBe(3);
      for (const item of evidence) {
        const png = await readFile(item.screenshotPath);
        expect(png.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
        expect(createHash("sha256").update(png).digest("hex")).toBe(item.screenshotSha256);
        expect(html).toContain(png.toString("base64"));
      }
    } finally { db.close(); }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
