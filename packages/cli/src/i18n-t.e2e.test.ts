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

it("captures i18n-t fragments and tagged messages separately from adjacent text and nested slot keys", async () => {
  const root = await mkdtemp(join(tmpdir(), "collect-i18n-t-"));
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
      type: "module", dependencies: { vite: "*", "@vitejs/plugin-vue": "*", vue: "*", "vue-i18n": "*", "vue-router": "*" },
    }));
    await writeFile(join(project, "vite.config.js"), "import vue from '@vitejs/plugin-vue'; export default { plugins: [vue()] }");
    await writeFile(join(project, "index.html"), '<div id="app"></div><script type="module" src="/src/main.js"></script>');
    const labels = {
      agreement: "我已阅读{policy}并同意。",
      instructions: "请在{0}中查看{1}。",
      policy: "隐私政策",
      scoped: "仅在{place}可用。",
    };
    await writeFile(join(project, "src/locales/zh-cn/notice.json"), JSON.stringify(labels));
    await writeFile(join(project, "src/main.js"), `
      import { createApp } from 'vue'
      import { createI18n } from 'vue-i18n'
      import App from './App.vue'
      import notice from './locales/zh-cn/notice.json'
      createApp(App).use(createI18n({ legacy: false, locale: 'zh-CN', messages: { 'zh-CN': { notice } } })).mount('#app')
    `);
    await writeFile(join(project, "src/App.vue"), `
      <script setup>
        import { I18nT as ScopedTranslation, useI18n } from 'vue-i18n'
        import notice from './locales/zh-cn/notice.json'
        const local = useI18n({ useScope: 'local', messages: { 'zh-CN': { notice } } })
        const { t } = useI18n({ useScope: 'global' })
        const path = ['notice', 'instructions'].join('.')
      </script>
      <template>
        <main>
          <span>注册提示</span>
          <i18n-t keypath="notice.agreement">
            <template #policy><a href="#privacy"><strong>{{ t('notice.policy') }}</strong></a></template>
          </i18n-t>
          <span>其他条款</span>
          <i18n-t :keypath="path" tag="p" scope="global">
            <strong>设置</strong>
            <em>授权记录</em>
          </i18n-t>
          <span>帮助中心</span>
          <ScopedTranslation keypath="notice.scoped" :i18n="local" tag="section">
            <template #place><strong>本页</strong></template>
          </ScopedTranslation>
        </main>
      </template>
    `);
    const { configFile } = await run("init");
    expect(JSON.parse(await readFile(configFile, "utf8")).browser.headless).toBe(true);
    const result = await run("run", "--foreground", "--key", "notice.agreement", "notice.instructions", "notice.policy", "notice.scoped");
    const projects = join(state, "projects");
    const db = new DatabaseSync(join(projects, (await readdir(projects))[0], "state.sqlite"), { readOnly: true });
    try {
      const rows = db.prepare("SELECT data_json FROM evidence WHERE session_id=? ORDER BY key_path").all(result.sessionId);
      const evidence = rows.map(row => JSON.parse(String(row.data_json)));
      expect(evidence.map(({ key, text, source }) => ({ key, text: text.replace(/\s+/gu, ""), source }))).toEqual([
        { key: "notice.agreement", text: "我已阅读隐私政策并同意。", source: "deterministic" },
        { key: "notice.instructions", text: "请在设置中查看授权记录。", source: "deterministic" },
        { key: "notice.policy", text: labels.policy, source: "deterministic" },
        { key: "notice.scoped", text: "仅在本页可用。", source: "deterministic" },
      ]);
      const [agreement, instructions, policy] = evidence;
      expect(agreement.rect.x).toBeGreaterThan(instructions.rect.x);
      expect(agreement.rect.y + agreement.rect.height).toBeLessThanOrEqual(instructions.rect.y);
      expect(policy.rect.x).toBeGreaterThan(agreement.rect.x);
      expect(policy.rect.x + policy.rect.width).toBeLessThan(agreement.rect.x + agreement.rect.width);
      expect(result.status.counts).toMatchObject({ total: 4, captured: 4 });
      expect(result.workbook).toMatchObject({ rowCount: 4, htmlImageCount: 4 });
      const html = await readFile(result.workbook.htmlPath, "utf8");
      expect(new Set(evidence.map(item => item.screenshotSha256)).size).toBe(4);
      for (const item of evidence) {
        expect(item.rect.width).toBeGreaterThan(0);
        expect(item.rect.height).toBeGreaterThan(0);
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
