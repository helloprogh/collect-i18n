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

it("automatically captures the HTML body of ElMessageBox separately from title and actions", async () => {
  const root = await mkdtemp(join(tmpdir(), "collect-messagebox-"));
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
      type: "module", dependencies: { vite: "*", vue: "*", "vue-i18n": "*", "vue-router": "*", "element-plus": "*" },
    }));
    await writeFile(join(project, "vite.config.js"), "export default {}");
    await writeFile(join(project, "index.html"), '<div id="app"></div><script type="module" src="/src/main.js"></script>');
    const labels = {
      title: "归档确认",
      body: "<p>确定归档&nbsp;<strong title='分组 > 3'>{name}</strong>吗？</p><p><em>归档后可恢复&#x3002;</em></p>",
      cancel: "取消",
      confirm: "确认归档",
    };
    await writeFile(join(project, "src/locales/zh-cn/archive.json"), JSON.stringify(labels));
    await writeFile(join(project, "src/main.js"), `
      import { createApp, h } from 'vue'
      import { createI18n, useI18n } from 'vue-i18n'
      import { ElMessageBox } from 'element-plus'
      import 'element-plus/dist/index.css'
      import archive from './locales/zh-cn/archive.json'
      const app = createApp({ setup() {
        const { t } = useI18n()
        function review() {
          ElMessageBox.confirm(t('archive.body', { name: '季度报表' }), t('archive.title'), {
            dangerouslyUseHTMLString: true,
            cancelButtonText: t('archive.cancel'),
            confirmButtonText: t('archive.confirm'),
          }).catch(() => {})
        }
        return () => h('button', { onClick: review }, '预览')
      } })
      app.use(createI18n({ legacy: false, locale: 'zh-CN', messages: { 'zh-CN': { archive } } })).mount('#app')
    `);
    const { configFile } = await run("init");
    const config = JSON.parse(await readFile(configFile, "utf8"));
    expect(config.browser.headless).toBe(true);
    // Let the default sweep discover the opener. No plan, selectors or timing hints.
    const result = await run("run", "--foreground", "--key", "archive.body", "archive.cancel", "archive.confirm", "archive.title");
    expect(result.status.counts).toMatchObject({ total: 4, captured: 4 });
    expect(result.workbook).toMatchObject({ rowCount: 4, htmlImageCount: 4 });
    const html = await readFile(result.workbook.htmlPath, "utf8");
    const projects = join(state, "projects");
    const db = new DatabaseSync(join(projects, (await readdir(projects))[0], "state.sqlite"), { readOnly: true });
    try {
      const rows = db.prepare("SELECT data_json FROM evidence WHERE session_id=? ORDER BY key_path").all(result.sessionId);
      const evidence = rows.map(row => JSON.parse(String(row.data_json)));
      expect(evidence).toMatchObject([
        { key: "archive.body", source: "deterministic", binding: "marker" },
        { key: "archive.cancel", text: labels.cancel },
        { key: "archive.confirm", text: labels.confirm },
        { key: "archive.title", text: labels.title },
      ]);
      const [body, cancel, confirm, title] = evidence;
      expect(body.text.replace(/\s+/gu, "")).toBe("确定归档季度报表吗？归档后可恢复。");
      expect(body.rect.width).toBeGreaterThan(0);
      expect(body.rect.height).toBeGreaterThan(0);
      expect(body.rect.y).toBeGreaterThan(title.rect.y);
      expect(body.rect.y + body.rect.height).toBeLessThanOrEqual(Math.min(cancel.rect.y, confirm.rect.y));
      const png = await readFile(body.screenshotPath);
      expect(png.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
      expect(createHash("sha256").update(png).digest("hex")).toBe(body.screenshotSha256);
      expect(html).toContain(png.toString("base64"));
      expect(new Set(evidence.map(item => item.screenshotSha256)).size).toBe(4);
    } finally { db.close(); }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
