import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, it } from "vitest";

const execute = promisify(execFile);
const repo = fileURLToPath(new URL("../../../", import.meta.url));
const cli = join(repo, "plugins/dsh-collect-i18n/cli/bootstrap.mjs");

it("recovers a stopped manual queue in one foreground batch, validating scope, stdin and artifact isolation", async () => {
  const root = await mkdtemp(join(tmpdir(), "collect-batch-"));
  const project = join(root, "worktree");
  const state = join(root, "state");
  const run = async (args: string[], stdin?: unknown) => {
    const pending = execute(process.execPath, [cli, "--json", "--project", project, ...args], {
      timeout: 45_000,
      env: { ...process.env, COLLECT_I18N_STATE_DIR: state, COLLECT_I18N_REUSE_SERVER: "0" },
    });
    pending.child.stdin?.end(stdin === undefined ? undefined : JSON.stringify(stdin));
    const { stdout } = await pending;
    return JSON.parse(stdout).data;
  };
  try {
    await mkdir(join(project, "src/locales/zh-cn"), { recursive: true });
    await symlink(join(repo, "examples/vue-i18n-translation-lab/node_modules"), join(project, "node_modules"), "junction");
    await writeFile(join(project, "package.json"), JSON.stringify({
      type: "module", dependencies: { vite: "*", vue: "*", "vue-i18n": "*" },
    }));
    await writeFile(join(project, "index.html"), '<div id="app"></div><script type="module" src="/src/main.js"></script>');
    await writeFile(join(project, "src/locales/zh-cn/form.json"), JSON.stringify({ title: "标题", save: "保存", cancel: "取消" }));
    await writeFile(join(project, "src/main.js"), `
      import { createApp, h, ref } from "vue"
      import { createI18n, useI18n } from "vue-i18n"
      import form from "./locales/zh-cn/form.json"
      const i18n = createI18n({ legacy: false, locale: localStorage.getItem("test-language") || "en",
        messages: { "zh-CN": { form }, en: { form: { title: "Title", save: "Save", cancel: "Cancel" } } } })
      createApp({ setup() {
        const { t } = useI18n()
        const open = ref(false)
        return () => h("main", [
          h("h1", t("form.title")), h("button", { id: "open", onClick: () => open.value = true }, "打开"),
          open.value && h("section", [h("h2", t("form.save")), h("p", t("form.cancel"))])
        ])
      } }).use(i18n).mount("#app")
    `);
    const init = await run(["init"]);
    const config = JSON.parse(await readFile(init.configFile, "utf8"));
    config.browser.sweep = { enabled: false };
    await writeFile(init.configFile, JSON.stringify(config));
    const initial = await run(["run", "--foreground", "--locale-file", "-"], {
      localeStorage: [{ name: "test-language", value: "zh-CN", area: "localStorage" }],
    });
    const id = initial.sessionId;
    const paths = initial.artifacts;
    expect(initial.status.counts).toMatchObject({ total: 3, captured: 1 });
    expect(paths.root).toContain(id);
    expect(initial.workbook.outputPath).toBe(join(paths.exportsDir, "collect-i18n-translations.xlsx"));
    await run(["finalize", "--session", id]);
    const plan = (targetKey: string) => ({ version: 1, targetKey, route: "/", steps: [
      { type: "click", locator: { kind: "css", value: "#open" } }, { type: "waitForKey", key: targetKey },
    ] });
    const command = ["capture", "--foreground", "--session", id, "--plan-file", "-"];
    await expect(run(command, [plan("form.save"), plan("unknown")])).rejects.toThrow(/不在会话范围/);
    expect(await readdir(paths.plansDir)).toEqual([]);
    const missing = { version: 1, targetKey: "form.cancel", route: "/", steps: [
      { type: "waitForKey", key: "form.cancel", timeoutMs: 250 },
    ] };
    const result = await run(command, [plan("form.title"), missing, plan("form.save"), plan("form.cancel")]);
    expect(result).toMatchObject({
      remaining: 0, status: { status: "stopped", counts: { total: 3, captured: 3 } },
      batch: { plans: 4, targets: 3, executed: 2, captured: 3, recoveredKeys: ["form.cancel"], unresolvedKeys: [] },
      interactions: [
        { keyPath: "form.title", status: "captured" },
        { keyPath: "form.cancel", error: expect.any(String) },
        { keyPath: "form.save", status: "captured", additionalKeys: ["form.cancel"] },
        { keyPath: "form.cancel", status: "captured" },
      ],
    });
    expect(await readdir(join(project, ".collect-i18n"))).toEqual(["config.json"]);
    expect((await readdir(paths.evidenceDir)).filter(name => name.endsWith(".png"))).toHaveLength(3);
    const summary = await run(["artifacts", "--session", id, "--verify"]);
    expect(summary.verification).toMatchObject({ ok: true, checked: 3, verified: 3, problems: [] });
    expect(summary.plans).toHaveLength(4);
    expect(summary.batches).toEqual([result.batch.reportPath]);
    const batch = JSON.parse(await readFile(result.batch.reportPath, "utf8"));
    expect(batch.attempts.map((item: { executed: boolean }) => item.executed)).toEqual([false, true, true, false]);
    expect(batch.attempts[1]).toMatchObject({ finalStatus: "captured", error: expect.any(String) });
    const repeat = await run([...command, "--summary"], [plan("form.save"), plan("form.cancel")]);
    expect(repeat.batch).toMatchObject({ plans: 2, captured: 2, unresolved: 0, executed: 0 });
    expect(repeat.interactions).toBeUndefined();
    expect(repeat.batch.reportPath).not.toBe(result.batch.reportPath);
    expect(summary.exports).toHaveLength(1);
    expect(summary.exports[0].htmlImageCount).toBe(1);
    const final = await run(["export", "--session", id]);
    expect(final).toMatchObject({ outputPath: initial.workbook.outputPath, htmlImageCount: 3 });
    const manifest = await readFile(paths.manifest, "utf8");
    expect(manifest).not.toContain("test-language");
    expect(JSON.parse(manifest)).toMatchObject({ status: "stopped", remainingKeys: [], exports: [{ htmlImageCount: 3 }] });
    expect((await run(["artifacts", "--list"])).sessions[0].sessionId).toBe(id);
    const { keyPath, screenshotPath } = JSON.parse(manifest).tasks[0];
    const original = await readFile(screenshotPath);
    await rm(screenshotPath);
    await expect(run(["artifacts", "--restore-from", final.htmlPath])).rejects.toThrow("--session");
    const repair = await run(["artifacts", "--session", id, "--restore-from", final.htmlPath, "--summary"]);
    expect(repair).toMatchObject({
      total: 3, remaining: 0, captured: 3, planCount: 4, batchCount: 2, latestExport: { htmlImageCount: 3 },
      verification: { restoredKeys: [keyPath], restored: 1, verified: 3, ok: true },
    });
    expect(repair.plans).toBeUndefined();
    expect(await readFile(screenshotPath)).toEqual(original);
    const resumed = await run(["run", "--session", id, "--foreground"]);
    expect(resumed).toMatchObject({ reused: true, sessionId: id, status: { counts: { captured: 3 } } });
    expect((await run(["artifacts", "--list"])).sessions).toHaveLength(1);
    expect(await readdir(join(paths.root, "../.."))).not.toContain("service.json");
  } finally { await rm(root, { force: true, recursive: true }); }
}, 90_000);
