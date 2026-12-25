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

it("automatically captures a nested canvas hint while dragging, then the released state, without activating destructive controls", async () => {
  const root = await mkdtemp(join(tmpdir(), "collect-deep-scenes-"));
  const project = join(root, "app");
  const state = join(root, "state");
  const audit = join(root, "events.log");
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
    await writeFile(join(project, "vite.config.js"), `
      import { appendFileSync } from 'node:fs'
      export default { plugins: [{ name: 'event-log', configureServer(server) {
        server.middlewares.use('/audit', (request, response) => {
          appendFileSync(${JSON.stringify(audit)}, request.url + '\\n')
          response.end()
        })
      } }] }
    `);
    await writeFile(join(project, "index.html"), '<div id="app"></div><script type="module" src="/src/main.js"></script>');
    const labels = { detail: "流程图详情", during: "松开后移入此图层", moved: "已平移画布" };
    await writeFile(join(project, "src/locales/zh-cn/diagram.json"), JSON.stringify(labels));
    await writeFile(join(project, "src/main.js"), `
      import { createApp, h, ref } from 'vue'
      import { createI18n, useI18n } from 'vue-i18n'
      import diagram from './locales/zh-cn/diagram.json'
      let logged = Promise.resolve()
      const log = event => { logged = logged.then(() => fetch('/audit/' + event)) }
      const app = createApp({ setup() {
        const { t } = useI18n()
        const outer = ref(), inner = ref(), advanced = ref(false), opened = ref(false), moved = ref(false)
        const moving = ref(false), hint = ref()
        let startX, distance = 0
        function unsafeButtons() {
          return ['保存', '删除', '确认', '提交'].map(label => h('button', {
            type: 'button', 'aria-haspopup': 'dialog', onClick: () => log('unsafe')
          }, label))
        }
        return () => h('main', [
          h('button', { 'aria-haspopup': 'dialog', onClick() {
            outer.value.showModal()
            log('outer')
          } }, '查看流程'),
          h('dialog', { ref: outer }, [
            ...unsafeButtons(),
            h('button', { role: 'tab', 'aria-selected': advanced.value, onClick() {
              advanced.value = true
              log('tab')
            } }, '高级'),
            advanced.value && h('button', { 'aria-haspopup': 'dialog', onClick() {
              inner.value.showModal()
              opened.value = true
              log('inner')
            } }, '查看详情')
          ]),
          h('dialog', { ref: inner }, opened.value && [
            ...unsafeButtons(),
            h('h2', t('diagram.detail')),
            h('canvas', {
              width: 640, height: 320, style: 'display:block;cursor:grab;background:#dbeafe;touch-action:none',
              onPointerdown(e) {
                if (!e.isTrusted || e.button !== 0) return
                startX = e.clientX
                distance = 0
                e.target.setPointerCapture(e.pointerId)
                log('down')
              },
              onPointermove(e) {
                if (!e.isTrusted || startX === undefined || !(e.buttons & 1)) return
                distance = e.clientX - startX
                if (!moving.value && Math.abs(distance) > 40) {
                  moving.value = true
                  log('moving')
                }
              },
              onPointerup(e) {
                // Hide immediately, even before Vue flushes the unmount.
                if (hint.value) hint.value.hidden = true
                moving.value = false
                if (e.isTrusted && e.button === 0 && startX !== undefined && Math.abs(distance) > 40) {
                  moved.value = true
                  log('pan')
                }
                startX = undefined
              }
            }),
            moving.value && h('aside', { ref: hint }, t('diagram.during')),
            moved.value && h('p', t('diagram.moved'))
          ])
        ])
      } })
      app.use(createI18n({ legacy: false, locale: 'zh-CN', messages: { 'zh-CN': { diagram } } })).mount('#app')
    `);
    const { configFile } = await run("init");
    expect(JSON.parse(await readFile(configFile, "utf8")).browser.headless).toBe(true);
    const result = await run("run", "--foreground", "--key", "diagram.detail", "diagram.during", "diagram.moved");
    const events = (await readFile(audit, "utf8")).trim().split("\n");
    expect(events).not.toContain("/unsafe");
    expect(events.slice(0, 6)).toEqual(["/outer", "/tab", "/inner", "/down", "/moving", "/pan"]);
    expect(result.status.counts).toMatchObject({ total: 3, captured: 3 });
    expect(result.workbook).toMatchObject({ rowCount: 3, imageCount: 0, htmlImageCount: 3 });
    const next = await run("agent", "next", "--session", result.sessionId);
    expect(next).toMatchObject({ done: true, reason: "queue_empty", remainingKeys: [] });
    expect(next.guidance).toBeUndefined();
    const html = await readFile(result.workbook.htmlPath, "utf8");
    const projects = join(state, "projects");
    const db = new DatabaseSync(join(projects, (await readdir(projects))[0], "state.sqlite"), { readOnly: true });
    try {
      const rows = db.prepare("SELECT data_json FROM evidence WHERE session_id=? ORDER BY key_path").all(result.sessionId);
      expect(rows).toHaveLength(3);
      const evidence = rows.map(row => JSON.parse(String(row.data_json)));
      expect(evidence).toMatchObject([
        { key: "diagram.detail", text: labels.detail, source: "deterministic", binding: "marker" },
        { key: "diagram.during", text: labels.during, source: "deterministic", binding: "marker" },
        { key: "diagram.moved", text: labels.moved, source: "deterministic", binding: "marker" },
      ]);
      for (const item of evidence) {
        const png = await readFile(item.screenshotPath);
        expect(png.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
        expect(createHash("sha256").update(png).digest("hex")).toBe(item.screenshotSha256);
        expect(html).toContain(png.toString("base64"));
      }
      expect(new Set(evidence.map(item => item.screenshotSha256)).size).toBe(3);
    } finally { db.close(); }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
