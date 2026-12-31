import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, it, onTestFinished } from "vitest";

const execute = promisify(execFile);
const repo = fileURLToPath(new URL("../../../", import.meta.url));
const cli = join(repo, "plugins/dsh-collect-i18n/cli/bootstrap.mjs");

// Each field is created by the last successful validation. Skipping a step,
// navigating again, or changing the row ID breaks the real UI interaction.
const checks = Array.from({ length: 12 }, (_, i) => "item-" + (i + 1));
const locator = (value: string) => ({ kind: "testId", value });
const waitForKey = (key: string) => ({ type: "waitForKey", key, timeoutMs: 2_000 });
const waitForMock = (id: string) => ({ type: "waitForMock", id, timeoutMs: 2_000 });
const click = (id: string) => ({ type: "click", locator: locator(id), timeoutMs: 2_000 });
function plan(revision: number) {
  return {
    version: 1, route: "/", targetKey: "flow.review",
    mocks: [{ id: "policy", url: "/api/policy.json", once: true, body: { threshold: 30 } }],
    steps: [
      { type: "stage", id: "pick", mocks: [
        { id: "list", url: "/api/orders.json", once: true, body: { items: [{ id: 42, days: 45, kind: "EXPRESS" }] } },
      ] },
      waitForMock("list"), waitForMock("policy"), waitForKey("flow.overdue"), { type: "capture" },
      { type: "stage", id: "qualify", mocks: [
        { id: "draft", url: "/api/orders/42", method: "GET", query: { view: "full" },
          body: { data: { id: 42, revision: 7, state: "DRAFT", checks } } },
      ] },
      click("open"), waitForMock("draft"),
      ...checks.flatMap((value, i) => [
        { type: "waitForLocator", locator: locator("field-" + i), timeoutMs: 2_000 },
        { type: "fill", locator: locator("field-" + i), value, timeoutMs: 2_000 },
        click("next"),
        { type: "waitForLocator", locator: locator("field-" + i), state: "detached", timeoutMs: 2_000 },
      ]),
      // Entering the next stage must checkpoint this visible sibling even
      // without an explicit capture, before the next action removes it.
      waitForKey("flow.ready"),
      { type: "stage", id: "submit", mocks: [
        { id: "submit", url: "/api/orders/42/submit", method: "POST", requestBody: { revision, checks },
          once: true, body: { ok: true } },
        { id: "refreshed", url: "/api/orders/42", method: "GET", query: { view: "full" },
          delayMs: 200, body: { data: { id: 42, revision: 8, state: "REVIEW" } } },
      ] },
      click("submit"), waitForMock("submit"), waitForMock("refreshed"),
      { type: "waitForLocator", locator: locator("saving"), state: "hidden", timeoutMs: 2_000 },
      waitForKey("flow.review"), { type: "capture" },
    ],
  };
}

async function setupFixture(overrides: Record<string, string>) {
  const root = await mkdtemp(join(tmpdir(), "collect-stages-"));
  const project = join(root, "worktree");
  const state = join(root, "state");
  const run = async (args: string[], stdin?: unknown) => {
    const pending = execute(process.execPath, [cli, "--json", "--project", project, ...args], {
      timeout: 65_000,
      env: { ...process.env, COLLECT_I18N_STATE_DIR: state, COLLECT_I18N_REUSE_SERVER: "0", COLLECT_I18N_SKIP_DRIVER_INSTALL: "1" },
    });
    pending.child.stdin?.end(stdin === undefined ? undefined : JSON.stringify(stdin));
    const { stdout } = await pending;
    return JSON.parse(stdout).data;
  };
  onTestFinished(() => rm(root, { force: true, recursive: true }));
  const files = {
    "package.json": JSON.stringify({ type: "module", dependencies: { axios: "*", vite: "*", vue: "*", "vue-i18n": "*" } }),
    "vite.config.js": `
      import { writeFileSync } from "node:fs"
      export default { plugins: [{ name: "detect-write", configureServer(server) {
        server.middlewares.use((req, res, next) => {
          if (req.method !== "POST") return next()
          writeFileSync(new URL("./unexpected-write", import.meta.url), "write")
          res.end("{}")
        })
      } }] }
    `,
    "index.html": '<div id="app"></div><script type="module" src="/src/main.js"></script>',
    ...overrides,
  };
  for (const [file, content] of Object.entries(files)) {
    await mkdir(join(project, file, ".."), { recursive: true });
    await writeFile(join(project, file), content);
  }
  await symlink(join(repo, "examples/vue-i18n-translation-lab/node_modules"), join(project, "node_modules"), "junction");
  const init = await run(["init"]);
  const config = JSON.parse(await readFile(init.configFile, "utf8"));
  config.browser.sweep = { enabled: false };
  await writeFile(init.configFile, JSON.stringify(config));
  return { run, state, project };
}

it("retains valid stages of a long wizard, diagnoses a blocked write and recovers the remaining keys in the same session", async () => {
  const { run, state, project } = await setupFixture({
    "public/api/policy.json": JSON.stringify({ threshold: 90 }),
    "public/api/orders.json": JSON.stringify({ items: [] }),
    "src/locales/zh-cn/flow.json": JSON.stringify({
      overdue: "逾期快件", ready: "已核对全部材料", review: "审核状态：{state}", escalated: "已转交复核",
    }),
    "src/main.js": `
      import { createApp, h, onMounted, ref } from "vue"
      import { createI18n, useI18n } from "vue-i18n"
      import flow from "./locales/zh-cn/flow.json"
      const read = url => fetch(url).then(r => r.json())
      const i18n = createI18n({ legacy: false, locale: "zh-CN", messages: { "zh-CN": { flow } } })
      createApp({ setup() {
        const { t } = useI18n()
        const row = ref(), current = ref(), answers = ref([]), saving = ref(false)
        onMounted(async () => {
          const [orders, policy] = await Promise.all([read("/api/orders.json"), read("/api/policy.json")])
          row.value = orders.items.find(x => x.kind === "EXPRESS" && x.days > policy.threshold)
        })
        async function load() {
          const { data } = await read("/api/orders/" + row.value.id + "?view=full")
          if (data.id === row.value.id) current.value = data
        }
        function next() {
          const field = document.querySelector("input")
          if (field.value === current.value.checks[answers.value.length]) answers.value.push(field.value)
        }
        async function submit() {
          saving.value = true
          try {
            const response = await fetch("/api/orders/" + row.value.id + "/submit?token=private-query", {
              method: "POST", body: JSON.stringify({ revision: current.value.revision, checks: answers.value, extra: "private-body" })
            }).then(r => r.json())
            if (response.ok) await load()
          } catch {} finally { saving.value = false }
        }
        const button = (id, label, onClick) => h("button", { "data-testid": id, onClick }, label)
        return () => {
          const record = current.value, i = answers.value.length
          if (!row.value) return h("main")
          if (!record) return h("main", [h("p", t("flow.overdue")), button("open", "查看详情", load)])
          if (record.state === "REVIEW" && record.revision === 8) return h("main", [
            h("p", t("flow.review", { state: "待复核" })), h("p", t("flow.escalated"))
          ])
          if (i < record.checks.length) return h("main", [
            h("input", { key: i, "data-testid": "field-" + i }), button("next", "下一项", next)
          ])
          return h("main", [
            h("p", t("flow.review", { state: "草稿" })), h("p", t("flow.ready")),
            button("submit", "送审", submit), h("span", { "data-testid": "saving", hidden: !saving.value }, "处理中")
          ])
        }
      } }).use(i18n).mount("#app")
    `,
  });
  const first = await run(["run", "--foreground", "--plan-file", "-"], plan(6));
  expect(first.interactions[0]).toMatchObject({
    code: "unmocked_write",
    details: {
      stageId: "submit", completedStages: ["pick", "qualify"], stageStep: expect.any(Number),
      targetState: { key: "flow.review", mounted: 1, visible: 1, inViewport: 1, attributes: [] },
      missingMockIds: ["submit", "refreshed"], blockedWrite: { method: "POST", path: "/api/orders/:id/submit" },
      visibleKeys: expect.arrayContaining(["flow.ready"]),
      additionalKeys: expect.arrayContaining(["flow.overdue", "flow.ready"]),
      requests: expect.arrayContaining([expect.objectContaining({
        stageId: "submit", method: "POST", misses: [{ id: "submit", reason: "requestBody" }],
      })]),
    },
  });
  expect(first.batch).toMatchObject({ captured: 0, newCaptures: 2, unresolvedKeys: ["flow.review"] });
  expect(first.workbook.stats).toMatchObject({ total: 4, captured: 2 });
  const report = await readFile(first.batch.reportPath, "utf8");
  expect(report).not.toMatch(/private-query|private-body|item-12/);
  expect(JSON.parse(report).attempts[0].details).toEqual(first.interactions[0].details);

  const session = first.sessionId;
  await run(["finalize", "--session", session]);
  const command = ["capture", "--foreground", "--session", session, "--plan-file", "-"];
  const before = await run(["artifacts", "--session", session]);
  const oversized = { ...plan(7), mocks: [{ id: "policy", url: "/api/policy.json", body: "测".repeat(700_000) }] };
  await expect(run(command, [plan(7), oversized])).rejects.toThrow(/2000000/);
  const preview = await run([...command, "--dry-run"], plan(7));
  expect(preview).toMatchObject({ dryRun: true, plans: [{
    steps: 64, timeoutMs: 180_000, skip: false, blockUnmockedWrites: true, requiredMockIds: ["policy"],
    initialStatus: "needs_manual", captureSteps: [5, 64],
    stages: [
      { id: "pick", index: 1, requiredMockIds: ["list"] },
      { id: "qualify", index: 6, requiredMockIds: ["draft"] },
      { id: "submit", index: 58, requiredMockIds: ["submit", "refreshed"] },
    ],
  }] });
  expect(JSON.stringify(preview)).not.toContain("item-12");
  const after = await run(["artifacts", "--session", session]);
  expect(after.plans).toEqual(before.plans);
  expect(after.batches).toEqual(before.batches);
  const recovered = await run(command, plan(7));
  expect(recovered.interactions[0]).toMatchObject({
    status: "captured", additionalKeys: ["flow.escalated"],
    mockHits: ["policy", "list", "draft", "submit", "refreshed"].map(id => ({ id, count: 1 })),
  });
  expect(recovered.batch).toMatchObject({ captured: 1, newCaptures: 2, unresolved: 0 });
  expect(recovered.remaining).toBe(0);
  expect(await readdir(project)).not.toContain("unexpected-write");
  const verified = await run(["artifacts", "--session", session, "--verify"]);
  expect(verified.verification).toMatchObject({ ok: true, checked: 4, verified: 4 });
  const projects = join(state, "projects");
  const db = new DatabaseSync(join(projects, (await readdir(projects))[0], "state.sqlite"), { readOnly: true });
  try {
    const rows = db.prepare("SELECT data_json FROM evidence WHERE session_id=?").all(session);
    const evidence = new Map(rows.map(row => {
      const item = JSON.parse(String(row.data_json));
      return [item.key, item] as const;
    }));
    expect(evidence.get("flow.overdue").stageId).toBe("pick");
    expect(evidence.get("flow.ready").stageId).toBe("qualify");
    expect(evidence.get("flow.overdue").mockHits).toHaveLength(2);
    expect(evidence.get("flow.ready").mockHits).toHaveLength(3);
    expect(evidence.get("flow.review")).toMatchObject({ stageId: "submit", source: "manual", binding: "marker", text: "审核状态：待复核" });
    expect(evidence.get("flow.review").plan.steps).toHaveLength(64);
  } finally { db.close(); }
  expect(await run(["export", "--session", session])).toMatchObject({ rowCount: 4, htmlImageCount: 4 });
}, 150_000);

it("distinguishes an Axios adapter from HTTP, verifies delivery across a hash change and discards cancelled frames", async () => {
  const { run, project } = await setupFixture({
    "src/locales/zh-cn/review.json": JSON.stringify({
      stale: "版本冲突", waiting: "正在送审", aborted: "正在撤销", normal: "未模拟的响应",
    }),
    "src/main.js": `
      import { createApp, h, onMounted, ref } from "vue"
      import { createI18n, useI18n } from "vue-i18n"
      import axios, { AxiosError } from "axios"
      import review from "./locales/zh-cn/review.json"
      const i18n = createI18n({ legacy: false, locale: "zh-CN", messages: { "zh-CN": { review } } })
      const local = axios.create({ baseURL: "/api", adapter: async config => {
        if (config.method === "post") await fetch("/unexpected", { method: "POST" })
        return { config, status: 200, data: { state: "NORMAL" }, headers: {} }
      } })
      local.interceptors.request.use(config => {
        if (config.method === "post") config.data.nested.revision = 7
        return config
      })
      createApp({ setup() {
        const { t } = useI18n()
        const path = "/review/42"
        const ready = ref(false), state = ref(""), routed = ref(false)
        const controller = new AbortController()
        onMounted(async () => {
          const [a, b, c] = await Promise.all([
            local.get(path), axios.get("/api" + path), local.get("/untouched")
          ])
          ready.value = a.data.state === "READY" && b.data.state === "HTTP" && c.data.state === "NORMAL"
        })
        async function submit(key) {
          state.value = key
          setTimeout(() => { location.hash = "review"; routed.value = true }, 200)
          try {
            await local.post(path, { nested: { extra: "private-body" } }, {
              params: { view: "edit", token: "private-query" }, signal: controller.signal,
            })
          } catch (error) {
            if (error instanceof AxiosError && error.response?.status === 409 && error.response.data.state === "STALE") {
              state.value = "stale"
            } else state.value = ""
          }
        }
        const button = (id, label, onClick) => h("button", { "data-testid": id, onClick }, label)
        return () => h("main", [
          ready.value && button("submit", "送审", () => submit("waiting")),
          ready.value && button("revoke", "撤销", () => submit("aborted")),
          button("abort", "中止", () => controller.abort()),
          button("reset", "重新读取", async () => {
            if ((await local.get(path)).data.state === "NORMAL") state.value = "normal"
          }),
          routed.value && h("span", { "data-testid": "routed" }, "送审进度"),
          state.value && h("p", t("review." + state.value)),
        ])
      } }).use(i18n).mount("#app")
    `,
  });
  const url = "/api/review/42";
  const plan = (revision: number, cancel = false) => {
    const targetKey = cancel ? "review.aborted" : "review.waiting";
    return {
      version: 1, route: "/", targetKey,
      steps: [
        { type: "stage", id: "mount", mocks: [
          { id: "local", transport: "axios", url, method: "GET", body: { state: "READY" } },
          { id: "http", url, method: "GET", body: { state: "HTTP" } },
        ] },
        waitForMock("local"), waitForMock("http"),
        { type: "stage", id: "submit", mocks: [
          { id: "conflict", transport: "axios", url, method: "POST", query: { view: "edit" },
            requestBody: { nested: { revision } }, status: 409, delayMs: 1_500, body: { state: "STALE" } },
        ] },
        click(cancel ? "revoke" : "submit"), { type: "waitForMockPending", id: "conflict", timeoutMs: 800 },
        { type: "waitForLocator", locator: locator("routed"), timeoutMs: 1_000 },
        waitForKey(targetKey), { type: "capture" },
        ...(cancel ? [click("abort")] : []), waitForMock("conflict"),
        ...(cancel ? [] : [waitForKey("review.stale")]),
      ],
    };
  };
  const first = await run(["run", "--foreground", "--plan-file", "-"], plan(6));
  expect(first.interactions[0]).toMatchObject({
    code: "unmocked_write",
    details: {
      stageId: "submit", missingMockIds: ["conflict"],
      requests: expect.arrayContaining([expect.objectContaining({
        method: "POST", transport: "axios", path: "/api/review/:id", misses: [{ id: "conflict", reason: "requestBody" }],
      })]),
    },
  });
  expect(await readFile(first.batch.reportPath, "utf8")).not.toMatch(/private-query|private-body/);
  const command = ["capture", "--foreground", "--session", first.sessionId, "--plan-file", "-"];
  const normal = {
    version: 1, route: "/", targetKey: "review.normal",
    steps: [click("reset"), waitForKey("review.normal"), { type: "capture" }],
  };
  const results = await run(command, [plan(7, true), plan(7), normal]);
  expect(results.interactions[0]).toMatchObject({
    code: "mock_not_matched", details: { missingMockIds: ["conflict"], mockHits: [
      { id: "local", count: 1 }, { id: "http", count: 1 }, { id: "conflict", count: 0 },
    ] },
  });
  expect(results.interactions[1]).toMatchObject({
    status: "captured", additionalKeys: ["review.stale"],
    mockHits: ["local", "http", "conflict"].map(id => ({ id, count: 1 })),
  });
  expect(results.interactions[2]).toMatchObject({ status: "captured", keyPath: "review.normal" });
  expect(results.batch).toMatchObject({ newCaptures: 3, unresolvedKeys: ["review.aborted"] });
  expect(await readdir(project)).not.toContain("unexpected-write");
  const verified = await run(["artifacts", "--session", first.sessionId, "--verify"]);
  expect(verified.verification).toMatchObject({ ok: true, checked: 3, verified: 3 });
}, 120_000);
