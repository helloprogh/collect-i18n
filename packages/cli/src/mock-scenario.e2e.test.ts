import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { StateStore } from "./store.js";

const execute = promisify(execFile);
const repo = fileURLToPath(new URL("../../../", import.meta.url));
const cli = join(repo, "plugins/dsh-collect-i18n/cli/bootstrap.mjs");
const runnerRequire = createRequire(join(repo, "packages/runner/package.json"));

it("replays first-render API mocks on an open hash route and rejects unmatched scenarios", async () => {
  const root = await mkdtemp(join(tmpdir(), "collect-mock-"));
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
    // The initial deterministic pass has already opened #/orders. Two APIs
    // load on mount, the third only after selecting an order in the list.
    const files = {
      "package.json": JSON.stringify({
        type: "module", dependencies: { vite: "*", vue: "*", "vue-i18n": "*", "vue-router": "*" },
      }),
      "vite.config.js": "export default {}",
      "index.html": '<div id="app"></div><script type="module" src="/src/main.js"></script>',
      "public/api/orders.json": JSON.stringify({ items: [{ status: "NORMAL", days: 0 }] }),
      "public/api/policy.json": JSON.stringify({ warnings: false }),
      "src/locales/zh-cn/form.json": JSON.stringify({ title: "订单管理", overdue: "逾期超过 30 天", empty: "暂无订单", review: "待人工复核" }),
      "src/main.js": `
        import { createApp, h } from 'vue'
        import { createI18n } from 'vue-i18n'
        import { createRouter, createWebHashHistory, RouterView } from 'vue-router'
        import form from './locales/zh-cn/form.json'
        const router = createRouter({ history: createWebHashHistory(), routes: [
          { path: '/', redirect: '/orders' },
          { path: '/orders', component: () => import('./panel.js') }
        ] })
        createApp({ render: () => h(RouterView) })
          .use(createI18n({ legacy: false, locale: 'zh-CN', messages: { 'zh-CN': { form } } }))
          .use(router).mount('#app')
      `,
      "src/panel.js": `
        import { h, onMounted, ref } from 'vue'
        import { useI18n } from 'vue-i18n'
        export default { setup() {
          const { t } = useI18n()
          const items = ref(null), policy = ref(null), detail = ref(null)
          async function open(row) {
            const { data } = await fetch('/api/detail/' + row.id).then(r => r.json())
            if (row.id === data.id) detail.value = data
          }
          onMounted(async () => {
            const [orders, settings] = await Promise.all([
              fetch('/api/orders.json').then(r => r.json()),
              fetch('/api/policy.json').then(r => r.json())
            ])
            items.value = orders.items
            policy.value = settings
          })
          return () => h('main', [
            h('h1', t('form.title')),
            items.value?.length === 0 && h('p', t('form.empty')),
            items.value?.[0]?.id && h('button', { 'data-testid': 'open', onClick: () => open(items.value[0]) }, '查看详情'),
            detail.value?.state === 'REVIEW' && h('p', t('form.review')),
            policy.value?.warnings && items.value.some(row => row.status === 'OVERDUE' && row.days > 30)
              && h('strong', t('form.overdue'))
          ])
        } }
      `,
    };
    for (const [file, content] of Object.entries(files)) {
      await mkdir(dirname(join(project, file)), { recursive: true });
      await writeFile(join(project, file), content);
    }
    await symlink(join(repo, "examples/vue-i18n-translation-lab/node_modules"), join(project, "node_modules"), "junction");
    const { configFile } = await run("init");
    const config = JSON.parse(await readFile(configFile, "utf8"));
    expect(config.browser.headless).toBe(true);
    config.browser.sweep = { enabled: true };
    await writeFile(configFile, JSON.stringify(config));
    const planFile = join(root, "plans.json");
    await writeFile(planFile, JSON.stringify([
      {
        version: 1, targetKey: "form.overdue", route: "/orders",
        mocks: [
          { id: "late", method: "GET", url: "/api/orders.json", body: { items: [{ status: "OVERDUE", days: 45 }] } },
          { id: "policy", method: "GET", url: "/api/policy.json", body: { warnings: true } },
        ],
        steps: [{ type: "waitForKey", key: "form.overdue", timeoutMs: 2_000 }],
      },
      {
        version: 1, targetKey: "form.review", route: "/orders",
        mocks: [
          { id: "list", method: "GET", url: "/api/orders.json", delayMs: 1_400, body: { items: [{ id: 42 }] } },
          { id: "detail", method: "GET", url: "/api/detail/42", body: { data: { id: 42, state: "REVIEW" } } },
        ],
        // No scripted click. The injected row exposes the details opener,
        // which exploration must use before the second request can match.
      },
      {
        version: 1, targetKey: "form.empty", route: "/orders",
        // The first response makes the target visible. The typo must still
        // invalidate this scenario before either evidence or a PNG is saved.
        mocks: [
          { id: "empty", method: "GET", url: "/api/orders.json", body: { items: [] } },
          { id: "typo", method: "GET", url: "/api/policy-typo.json", body: { warnings: true } },
        ],
        steps: [{ type: "goto", path: "/orders" }, { type: "waitForKey", key: "form.empty", timeoutMs: 2_000 }],
      },
    ]));
    const result = await run("run", "--foreground", "--key", "form.overdue", "form.review", "form.empty", "--plan-file", planFile);
    expect(result.interactions).toMatchObject([
      { keyPath: "form.overdue", status: "captured", mockHits: [{ id: "late", count: 1 }, { id: "policy", count: 1 }] },
      { keyPath: "form.review", status: "captured", mockHits: [{ id: "list", count: 1 }, { id: "detail", count: 1 }] },
      { keyPath: "form.empty", status: "needs_agent", error: expect.stringContaining("[mock_not_matched]") },
    ]);
    expect(result.interactions[2].error).toContain("empty=1, typo=0");
    expect(result.interactions[2]).toMatchObject({
      code: "mock_not_matched",
      details: {
        failedStep: { type: "capture" },
        mockHits: [{ id: "empty", count: 1 }, { id: "typo", count: 0 }],
        requests: expect.arrayContaining([expect.objectContaining({ method: "GET", path: "/api/policy.json" })]),
      },
    });
    expect(result.workbook).toMatchObject({ rowCount: 3, imageCount: 0, htmlImageCount: 2, stats: { captured: 2 } });
    const projects = join(state, "projects");
    const stateRoot = join(projects, (await readdir(projects))[0]);
    const db = new DatabaseSync(join(stateRoot, "state.sqlite"), { readOnly: true });
    try {
      const rows = db.prepare("SELECT data_json FROM evidence WHERE session_id=?").all(result.sessionId);
      expect(rows).toHaveLength(2);
      const byKey = new Map(rows.map(row => {
        const record = JSON.parse(String(row.data_json));
        return [record.key, record] as const;
      }));
      expect(byKey.get("form.review")).toMatchObject({ text: "待人工复核" });
      const evidence = byKey.get("form.overdue");
      expect(evidence).toMatchObject({
        key: "form.overdue", text: "逾期超过 30 天",
        mockHits: [{ id: "late", count: 1 }, { id: "policy", count: 1 }],
      });
      expect(new URL(evidence.route).hash).toBe("#/orders");
      expect((await readdir(dirname(evidence.screenshotPath))).filter(name => name.endsWith(".png"))).toHaveLength(2);
    } finally { db.close(); }
    const next = () => run("agent", "next", "--session", result.sessionId);
    const active = await next();
    expect(active.done).toBe(false);
    expect(active.remainingKeys).toBeUndefined();
    expect(active.guidance).toContain("agent execute");
    expect(active.guidance).toContain("mouseDown → mouseMove → waitForKey → capture → mouseUp");
    const { routeBatch } = active;
    expect(routeBatch.sourceFiles).toContain("src/panel.js");
    const line = files["src/panel.js"].split("\n").findIndex(text => text.includes("t('form.empty')")) + 1;
    expect(routeBatch.tasks[0]).toMatchObject({
      keyPath: "form.empty", locations: [{ file: "src/panel.js", line, match: "literal" }],
    });

    // The last failed mock still needs a screenshot after the Agent queue
    // closes. Neither the captured keys nor the out-of-scope title belong here.
    await run("finalize", "--session", result.sessionId);
    const empty = await next();
    expect(empty).toMatchObject({ done: true, reason: "queue_empty", remainingKeys: ["form.empty"] });
    expect(empty.guidance).toContain("manual capture");
    expect(empty.guidance).toContain("mockHits");
    const store = await StateStore.open(project, { stateRoot });
    try { store.setDeadline(result.sessionId, new Date(0).toISOString()); } finally { store.close(); }
    const expired = await next();
    expect(expired).toMatchObject({ done: true, reason: "deadline_reached", remainingSeconds: 0, remainingKeys: ["form.empty"] });
    expect(expired.guidance).toContain("manual capture");
    expect(expired.guidance).toContain("用户指定的截止时间");

    // Send the exported spreadsheet back without its companion HTML. Both
    // captured and uncaptured keys can be translated independently.
    const ExcelJS = createRequire(join(repo, "packages/excel/package.json"))("exceljs");
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(result.workbook.outputPath);
    const sheet = workbook.worksheets[0];
    expect(sheet.getRow(1).values.slice(1)).toEqual(["中文", "英文", "Key Path"]);
    expect(sheet.columnCount).toBe(3);
    expect(sheet.rowCount).toBe(4);
    expect(sheet.hasMerges).toBe(false);
    expect(sheet.getImages()).toHaveLength(0);
    expect(workbook.model.media ?? []).toHaveLength(0);
    const translations = new Map([["form.empty", "No orders"], ["form.overdue", "Over 30 days overdue"]]);
    for (let index = 2; index <= sheet.rowCount; index++) {
      const row = sheet.getRow(index);
      expect(row.getCell(2).value).toBe(row.getCell(1).value);
      const translation = translations.get(row.getCell(3).text);
      if (translation) row.getCell(2).value = translation;
    }
    const returned = join(root, "returned.xlsx");
    await workbook.xlsx.writeFile(returned);
    const args = ["import", "--session", result.sessionId, "--file", returned];
    const englishFile = join(project, "src/locales/en-us/form.json");
    expect(await run(...args, "--dry-run")).toMatchObject({
      totalRows: 3, translatedRows: 2, unchangedRows: 1, canApply: true, applied: false, writtenFiles: [],
    });
    await expect(readFile(englishFile)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await run(...args, "--apply")).toMatchObject({ applied: true, translatedRows: 2 });
    expect(JSON.parse(await readFile(englishFile, "utf8"))).toEqual({
      empty: "No orders", overdue: "Over 30 days overdue",
    });
    for (const [file, content] of Object.entries(files)) {
      expect(await readFile(join(project, file), "utf8")).toBe(content);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
